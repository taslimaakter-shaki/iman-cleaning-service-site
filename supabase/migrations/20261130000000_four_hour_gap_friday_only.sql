-- Four hours from estimated cleaning finish: the existing one-hour extension
-- plus three hours of travel. Existing reservations keep their agreements and
-- may retain their old spacing only with other unchanged legacy reservations.
-- New bookings, reschedules, and duration extensions use the new spacing.
begin;
lock table public.bookings in share row exclusive mode;
create temporary table iman_schedule_before on commit drop as
  select count(*) as n, md5(string_agg(md5(to_jsonb(b)::text), '' order by id)) as fingerprint
  from public.bookings b;
alter table public.bookings add column calendar_policy_version smallint not null default 1
  check (calendar_policy_version in (1, 2));
alter table public.bookings alter column calendar_policy_version set default 2;

create or replace function public.iman_booking_busy_period(b public.bookings)
returns tstzrange language plpgsql stable set search_path = public, pg_temp as $$
declare
  hours numeric;
  starts timestamptz;
  reservation_state text := coalesce(b.estimate #>> '{calendarReservation,state}', '');
begin
  if b.status not in ('Confirmed', 'Cleaner assigned', 'In progress', 'Completed') then
    if b.status <> 'New' then return null; end if;
    if reservation_state in ('draft', 'released') then return null; end if;
    if reservation_state not in ('creating', 'open') and
       b.created_at + interval '30 minutes' <= now() then return null; end if;
  end if;
  hours := coalesce(nullif(b.estimate ->> 'calendarReservationHours', '')::numeric,
                    nullif(b.estimate ->> 'teamHours', '')::numeric,
                    nullif(b.estimate ->> 'hours', '')::numeric, 2);
  if hours <= 0 or hours > 200 or hours = 'NaN'::numeric then
    raise exception 'Enter a valid appointment duration.' using errcode = '22023';
  end if;
  starts := b.schedule::timestamptz;
  if not isfinite(starts) then
    raise exception 'Enter a valid appointment start time.' using errcode = '22023';
  end if;
  return tstzrange(starts, starts + hours * interval '1 hour' + interval '3 hours', '[)');
end;
$$;

-- Keep the original function signature for existing callers during rollout.
create function public.iman_find_day_plan_v2(jobs jsonb, cursor_at timestamptz, previous_legacy boolean)
returns jsonb language plpgsql set search_path = public, pg_temp as $$
declare job jsonb; rest jsonb; tail jsonb; begins timestamptz; finishes timestamptz;
  gap_hours integer; travel_hours integer;
begin
  if jsonb_array_length(jobs) = 0 then return '[]'::jsonb; end if;
  for job in select value from jsonb_array_elements(jobs) order by (value->>'latest')::timestamptz, value->>'id' loop
    gap_hours := case when previous_legacy is null then 0
      when previous_legacy and coalesce((job->>'legacy')::boolean,false) then 2 else 3 end;
    begins := greatest(cursor_at + gap_hours * interval '1 hour', (job->>'earliest')::timestamptz);
    if begins > (job->>'latest')::timestamptz then continue; end if;
    finishes := begins + (job->>'hours')::numeric * interval '1 hour';
    select coalesce(jsonb_agg(value), '[]'::jsonb) into rest
      from jsonb_array_elements(jobs) where value->>'id' <> job->>'id';
    tail := public.iman_find_day_plan_v2(rest, finishes, coalesce((job->>'legacy')::boolean,false));
    if tail is not null then
      travel_hours := case when coalesce((job->>'legacy')::boolean,false)
        and coalesce((tail->0->>'legacy')::boolean,false) then 2 else 3 end;
      return jsonb_build_array(job || jsonb_build_object('start', begins, 'finish', finishes, 'travelHours', travel_hours)) || tail;
    end if;
  end loop;
  return null;
end;
$$;
create or replace function public.iman_find_day_plan(jobs jsonb, cursor_at timestamptz)
returns jsonb language sql set search_path = public, pg_temp as $$
  select public.iman_find_day_plan_v2(jobs, cursor_at, null);
$$;

create or replace function public.iman_rebuild_day_plans()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare day_record record; b public.bookings; jobs jsonb; plan jsonb; job jsonb;
  period tstzrange; opens timestamptz; closes timestamptz; earliest timestamptz;
  latest timestamptz; hours numeric; expiry timestamptz; pref jsonb; movable boolean;
begin
  -- Every row is derived calendar data; booking_id is its non-null primary key.
  delete from public.booking_calendar_slots where booking_id is not null;
  for day_record in
    select distinct (schedule::timestamptz at time zone 'America/New_York')::date as day
    from public.iman_calendar_visits() stored where public.iman_booking_busy_period(stored) is not null
      and upper(public.iman_booking_busy_period(stored)) > now()
    order by day
  loop
    opens := (day_record.day + time '08:00') at time zone 'America/New_York';
    closes := (day_record.day + time '20:30') at time zone 'America/New_York';
    jobs := '[]'::jsonb;
    for b in select * from public.iman_calendar_visits() stored
      where (schedule::timestamptz at time zone 'America/New_York')::date = day_record.day
        and public.iman_booking_busy_period(stored) is not null
        and upper(public.iman_booking_busy_period(stored)) > now()
      order by id
    loop
      period := public.iman_booking_busy_period(b);
      hours := extract(epoch from (upper(period) - lower(period) - interval '3 hours')) / 3600;
      pref := b.estimate->'arrivalPreference';
      movable := coalesce((pref->>'flexible')::boolean, false)
        and coalesce(pref->>'confirmationStatus', '') <> 'confirmed'
        and b.status in ('New', 'Confirmed', 'Cleaner assigned') and b.schedule::timestamptz > now();
      earliest := b.schedule::timestamptz;
      latest := earliest;
      if movable then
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

create function public.iman_guard_scheduling_policy()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare prior_active boolean := false; same_times boolean := false; same_capacity boolean := false;
  agreed_confirmation boolean := false; visit_at timestamptz; visit_day date;
begin
  if tg_op = 'UPDATE' then
    prior_active := public.iman_booking_busy_period(old) is not null;
    same_times := new.schedule::timestamptz is not distinct from old.schedule::timestamptz
      and (new.estimate->>'secondVisitSchedule')::timestamptz is not distinct from (old.estimate->>'secondVisitSchedule')::timestamptz;
    same_capacity := coalesce(new.estimate->>'calendarReservationHours',new.estimate->>'teamHours',new.estimate->>'hours','2')::numeric
      = coalesce(old.estimate->>'calendarReservationHours',old.estimate->>'teamHours',old.estimate->>'hours','2')::numeric;
    -- Confirming a previously agreed flexible arrival is not a new appointment.
    agreed_confirmation := old.calendar_policy_version = 1 and prior_active and same_capacity
      and coalesce((old.estimate #>> '{arrivalPreference,flexible}')::boolean,false)
      and coalesce(old.estimate #>> '{arrivalPreference,confirmationStatus}','') <> 'confirmed'
      and new.estimate #>> '{arrivalPreference,confirmationStatus}' = 'confirmed'
      and (new.schedule::timestamptz at time zone 'America/New_York')::date = (old.schedule::timestamptz at time zone 'America/New_York')::date
      and (new.schedule::timestamptz at time zone 'America/New_York')::time between
        (old.estimate #>> '{arrivalPreference,windowStart}')::time and (old.estimate #>> '{arrivalPreference,windowEnd}')::time
      and (new.estimate->>'secondVisitSchedule')::timestamptz is not distinct from (old.estimate->>'secondVisitSchedule')::timestamptz;
    new.calendar_policy_version := case when prior_active and same_capacity and
      (agreed_confirmation or (same_times and
       (new.estimate->'arrivalPreference') is not distinct from (old.estimate->'arrivalPreference')))
      then old.calendar_policy_version else 2 end;
  else
    new.calendar_policy_version := 2;
  end if;
  if public.iman_booking_busy_period(new) is null then return new; end if;
  -- Existing Friday commitments may be completed, paid, or extended at their
  -- agreed start. New capacity acquisition or a new start must follow Friday.
  if prior_active and (agreed_confirmation or (same_times and
    (old.calendar_policy_version = 1 or not coalesce((new.estimate #>> '{arrivalPreference,flexible}')::boolean,false)))) then return new; end if;
  for visit_at in select value from unnest(array[new.schedule::timestamptz,
      (new.estimate->>'secondVisitSchedule')::timestamptz]) as visits(value) where value is not null loop
    visit_day := (visit_at at time zone 'America/New_York')::date;
    if extract(isodow from visit_day) <> 5 then continue; end if;
    if (visit_at at time zone 'America/New_York')::time <> time '08:00'
       or coalesce((new.estimate #>> '{arrivalPreference,flexible}')::boolean,false) then
      raise exception 'Friday appointments are available only at 8:00 AM.' using errcode = '23P01';
    end if;
    if exists(select 1 from public.iman_calendar_visits() b where b.id <> new.id
      and (b.schedule::timestamptz at time zone 'America/New_York')::date = visit_day
      and public.iman_booking_busy_period(b) is not null) then
      raise exception 'Friday already has an appointment. Choose another date.' using errcode = '23P01';
    end if;
  end loop;
  return new;
end;
$$;
create trigger aab_iman_scheduling_policy_guard before insert or update on public.bookings
  for each row execute function public.iman_guard_scheduling_policy();

select public.iman_rebuild_day_plans();
do $$
begin
  if exists(select 1 from iman_schedule_before before_state cross join
    (select count(*) as n, md5(string_agg(md5((to_jsonb(b) - 'calendar_policy_version')::text), '' order by id)) as fingerprint
      from public.bookings b) after_state
    where before_state.n <> after_state.n or before_state.fingerprint is distinct from after_state.fingerprint) then
    raise exception 'Scheduling migration must preserve all customer booking data.';
  end if;
end;
$$;
-- The existing readiness RPC stays at 4 so the previous release continues to
-- work while this migration is installed. The new release checks this RPC.
create function public.iman_booking_scheduling_policy_version() returns integer
language sql stable security definer set search_path = public, pg_temp as $$ select 1; $$;
revoke all on function public.iman_booking_scheduling_policy_version() from public,anon,authenticated;
grant execute on function public.iman_booking_scheduling_policy_version() to service_role;
revoke all on function public.iman_find_day_plan_v2(jsonb,timestamptz,boolean) from public,anon,authenticated;
revoke all on function public.iman_guard_scheduling_policy() from public,anon,authenticated;
notify pgrst, 'reload schema';
commit;
