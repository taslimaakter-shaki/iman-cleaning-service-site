-- Limit conflict validation to the changed booking dates. An older unconfirmed
-- Anytime placeholder must not block checkout or CRM updates on unrelated days.
-- Public availability, Friday closure, gaps, prices and payment flows are unchanged.
begin;
lock table public.bookings in share row exclusive mode;
create temporary table iman_scoped_calendar_before on commit drop as
  select count(*) as n, md5(string_agg(md5(to_jsonb(b)::text), '' order by id)) as fingerprint
  from public.bookings b;

create or replace function public.iman_rebuild_day_plans_for_dates(affected_days date[])
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare day_record record; b public.bookings; jobs jsonb; plan jsonb; job jsonb;
  period tstzrange; opens timestamptz; closes timestamptz; earliest timestamptz;
  latest timestamptz; hours numeric; expiry timestamptz; pref jsonb; movable boolean;
  prior_slots jsonb; prior_slot jsonb; current_visit_number integer;
begin
  if coalesce(cardinality(affected_days), 0) = 0 then return; end if;
  -- Retain already-reserved starts before replacing only these dates' plans.
  select coalesce(jsonb_object_agg(booking_id || ':' || visit_number,
    jsonb_build_object('start', lower(busy), 'end', upper(busy))), '{}'::jsonb)
    into prior_slots from public.booking_calendar_slots
    where (lower(busy) at time zone 'America/New_York')::date = any(affected_days);
  delete from public.booking_calendar_slots
    where booking_id is not null
      and (lower(busy) at time zone 'America/New_York')::date = any(affected_days);
  for day_record in
    select distinct day from unnest(affected_days) as dates(day)
    where day is not null order by day
  loop
    opens := (day_record.day + time '08:00') at time zone 'America/New_York';
    closes := (day_record.day + time '20:30') at time zone 'America/New_York';
    jobs := '[]'::jsonb;
    for b in select * from public.iman_calendar_visits() stored
      where (schedule::timestamptz at time zone 'America/New_York')::date = day_record.day
        and public.iman_booking_busy_period(stored) is not null
      order by id
    loop
      period := public.iman_booking_busy_period(b);
      current_visit_number := case when
        ((b.estimate->>'secondVisitSchedule')::timestamptz at time zone 'America/New_York')::date = day_record.day
        then 2 else 1 end;
      prior_slot := prior_slots->(b.id || ':' || current_visit_number);
      -- A provisional 8 AM timestamp can end earlier than its actual reserved
      -- plan. Keep that plan occupied until its own reserved period ends.
      if upper(period) <= now()
        and coalesce((prior_slot->>'end')::timestamptz, upper(period)) <= now() then continue; end if;
      hours := extract(epoch from (upper(period) - lower(period) - interval '3 hours')) / 3600;
      pref := b.estimate->'arrivalPreference';
      movable := coalesce((pref->>'flexible')::boolean, false)
        and coalesce(pref->>'confirmationStatus', '') <> 'confirmed'
        and b.status in ('New', 'Confirmed', 'Cleaner assigned');
      earliest := b.schedule::timestamptz;
      latest := earliest;
      -- Passing a provisional timestamp must not turn an unconfirmed flexible
      -- booking into a fixed appointment at that placeholder. Keep its existing
      -- reservation for same-day updates, including completion and payment.
      if coalesce((pref->>'flexible')::boolean, false)
        and coalesce(pref->>'confirmationStatus', '') <> 'confirmed'
        and prior_slot is not null
        and (b.schedule::timestamptz <= now() or b.status in ('In progress', 'Completed')) then
        earliest := (prior_slot->>'start')::timestamptz;
        latest := earliest;
        if earliest < opens or earliest + hours * interval '1 hour' > closes then
          raise exception 'Cleaning and its reserved buffer must fit within 8 AM to 8:30 PM.' using errcode = '23P01';
        end if;
      elsif movable then
        if coalesce(pref->>'windowStart','') !~ '^\d{2}:\d{2}$' or coalesce(pref->>'windowEnd','') !~ '^\d{2}:\d{2}$' then
          raise exception 'A flexible booking has an invalid arrival window.' using errcode = '22023';
        end if;
        earliest := greatest(opens, now(), (day_record.day + (pref->>'windowStart')::time) at time zone 'America/New_York');
        latest := least(closes - hours * interval '1 hour', (day_record.day + (pref->>'windowEnd')::time) at time zone 'America/New_York');
      elsif earliest < opens or earliest + hours * interval '1 hour' > closes then
        raise exception 'Cleaning and its reserved buffer must fit within 8 AM to 8:30 PM.' using errcode = '23P01';
      end if;
      expiry := null;
      if b.status = 'New' and coalesce(b.estimate #>> '{calendarReservation,state}', '') not in ('creating', 'open') then
        expiry := b.created_at + interval '30 minutes';
      end if;
      jobs := jobs || jsonb_build_array(jsonb_build_object('id', b.id, 'earliest', earliest, 'latest', latest, 'hours', hours, 'expiry', expiry, 'legacy', b.calendar_policy_version = 1));
    end loop;
    -- Use the legacy two-hour minimum only as a lower bound for pruning.
    -- The planner enforces three hours whenever either neighbor is new.
    if (select sum((value->>'hours')::numeric) from jsonb_array_elements(jobs))
        + greatest(0, jsonb_array_length(jobs)-1)*2 > 12.5 then
      raise exception 'The day cannot fit all cleanings, reserved buffers and travel before 8:30 PM.' using errcode = '23P01';
    end if;
    plan := public.iman_find_day_plan(jobs, opens);
    if plan is null then
      raise exception 'No daily schedule fits the agreed arrival windows, reserved buffers and travel.' using errcode = '23P01';
    end if;
    for job in select value from jsonb_array_elements(plan) loop
      insert into public.booking_calendar_slots(booking_id,visit_number,busy,legacy_expires_at)
      select job->>'id', case when ((owner.estimate->>'secondVisitSchedule')::timestamptz at time zone 'America/New_York')::date = day_record.day then 2 else 1 end, tstzrange((job->>'start')::timestamptz, (job->>'finish')::timestamptz + (job->>'travelHours')::numeric * interval '1 hour', '[)'), (job->>'expiry')::timestamptz from public.bookings owner where owner.id=job->>'id';
    end loop;
  end loop;
end;
$$;

-- Keep the existing maintenance entry point, but normal writes are scoped below.
create or replace function public.iman_rebuild_day_plans()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare affected_days date[];
begin
  select array_agg(distinct day) into affected_days from (
    select (schedule::timestamptz at time zone 'America/New_York')::date as day
      from public.iman_calendar_visits() b
      where public.iman_booking_busy_period(b) is not null
        and upper(public.iman_booking_busy_period(b)) > now()
    union
    select (lower(busy) at time zone 'America/New_York')::date
      from public.booking_calendar_slots
  ) days;
  perform public.iman_rebuild_day_plans_for_dates(affected_days);
end;
$$;

create or replace function public.iman_sync_day_plans()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare affected_days date[];
begin
  if tg_op = 'INSERT' then
    select array_agg(distinct (visit_at at time zone 'America/New_York')::date)
      into affected_days from iman_new_bookings b,
      lateral unnest(array[b.schedule::timestamptz, (b.estimate->>'secondVisitSchedule')::timestamptz]) v(visit_at)
      where visit_at is not null;
  elsif tg_op = 'DELETE' then
    select array_agg(distinct (visit_at at time zone 'America/New_York')::date)
      into affected_days from iman_old_bookings b,
      lateral unnest(array[b.schedule::timestamptz, (b.estimate->>'secondVisitSchedule')::timestamptz]) v(visit_at)
      where visit_at is not null;
  else
    select array_agg(distinct (visit_at at time zone 'America/New_York')::date)
      into affected_days from (
        select schedule, estimate from iman_old_bookings
        union all select schedule, estimate from iman_new_bookings
      ) b,
      lateral unnest(array[b.schedule::timestamptz, (b.estimate->>'secondVisitSchedule')::timestamptz]) v(visit_at)
      where visit_at is not null;
  end if;
  perform public.iman_rebuild_day_plans_for_dates(affected_days);
  return null;
end;
$$;

-- Keep the existing BEFORE STATEMENT mutex: racing writes remain serialized.
-- Transition tables cover all rows in a bulk statement and both reschedule dates.
drop trigger iman_booking_calendar_guard on public.bookings;
create trigger iman_booking_calendar_insert after insert on public.bookings
  referencing new table as iman_new_bookings
  for each statement execute function public.iman_sync_day_plans();
create trigger iman_booking_calendar_update after update on public.bookings
  referencing old table as iman_old_bookings new table as iman_new_bookings
  for each statement execute function public.iman_sync_day_plans();
create trigger iman_booking_calendar_delete after delete on public.bookings
  referencing old table as iman_old_bookings
  for each statement execute function public.iman_sync_day_plans();

revoke all on function public.iman_rebuild_day_plans_for_dates(date[]) from public, anon, authenticated;
create function public.iman_booking_scoped_calendar_version() returns integer
language sql stable security definer set search_path = public, pg_temp as $$ select 1; $$;
revoke all on function public.iman_booking_scoped_calendar_version() from public, anon, authenticated;
grant execute on function public.iman_booking_scoped_calendar_version() to service_role;

do $$
begin
  if exists(select 1 from iman_scoped_calendar_before before_state cross join
    (select count(*) as n, md5(string_agg(md5(to_jsonb(b)::text), '' order by id)) as fingerprint
      from public.bookings b) after_state
    where before_state.n <> after_state.n or before_state.fingerprint is distinct from after_state.fingerprint) then
    raise exception 'Scheduling repair must preserve all customer booking data.';
  end if;
end;
$$;
notify pgrst, 'reload schema';
commit;
