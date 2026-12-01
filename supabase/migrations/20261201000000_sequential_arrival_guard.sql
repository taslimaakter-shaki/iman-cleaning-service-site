-- Install before the sequential-arrival application release. Earlier releases
-- remain compatible; existing appointments and customer data are not rewritten.
begin;
lock table public.bookings in share row exclusive mode;

create function public.iman_guard_arrival_sequence()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  snapshots jsonb := new.estimate->'arrivalSequence';
  snapshot jsonb; actual jsonb; expected jsonb;
  visit_at timestamptz; visit_day date;
  count_visits integer := 0;
begin
  if snapshots is null or public.iman_booking_busy_period(new) is null then return new; end if;
  -- Once capacity is acquired, payments, completion, extensions and approved
  -- reschedules retain the existing daily planner and its collision protection.
  if tg_op = 'UPDATE' and public.iman_booking_busy_period(old) is not null then return new; end if;
  if jsonb_typeof(snapshots) <> 'array' then
    raise exception 'Refresh the available appointment before booking.' using errcode = '23P01';
  end if;
  for visit_at in select value from unnest(array[new.schedule::timestamptz,
      (new.estimate->>'secondVisitSchedule')::timestamptz]) as visits(value) where value is not null loop
    count_visits := count_visits + 1;
    visit_day := (visit_at at time zone 'America/New_York')::date;
    select value into snapshot from jsonb_array_elements(snapshots)
      where value->>'date' = visit_day::text;
    if snapshot is null or (snapshot->>'start')::numeric <> extract(epoch from visit_at)*1000
       or jsonb_typeof(snapshot->'predecessors') <> 'array' then
      raise exception 'Refresh the available appointment before booking.' using errcode = '23P01';
    end if;
    -- The existing BEFORE STATEMENT calendar mutex serializes this comparison
    -- with confirmation, cancellation, rescheduling and competing checkouts.
    if exists(select 1 from public.iman_calendar_visits() b where b.id <> new.id
      and b.status = 'New' and public.iman_booking_busy_period(b) is not null
      and (b.schedule::timestamptz at time zone 'America/New_York')::date = visit_day) then
      raise exception 'Another checkout is reserving this date. Please refresh availability.' using errcode = '23P01';
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', b.id,
      'start', extract(epoch from b.schedule::timestamptz)*1000,
      'hours', coalesce(nullif(b.estimate->>'calendarReservationHours','')::numeric,
                        nullif(b.estimate->>'teamHours','')::numeric,
                        nullif(b.estimate->>'hours','')::numeric, 2),
      'preference', coalesce(b.estimate->'arrivalPreference','null'::jsonb))), '[]'::jsonb)
      into actual from public.iman_calendar_visits() b
      where b.id <> new.id and public.iman_booking_busy_period(b) is not null
        and upper(public.iman_booking_busy_period(b)) > now()
        and (b.schedule::timestamptz at time zone 'America/New_York')::date = visit_day;
    expected := snapshot->'predecessors';
    if jsonb_array_length(actual) <> jsonb_array_length(expected)
       or not (actual @> expected and expected @> actual) then
      raise exception 'The appointment sequence changed. Please refresh availability.' using errcode = '23P01';
    end if;
  end loop;
  if jsonb_array_length(snapshots) <> count_visits then
    raise exception 'Refresh the available appointment before booking.' using errcode = '23P01';
  end if;
  return new;
end;
$$;
create trigger aac_iman_arrival_sequence_guard before insert or update on public.bookings
  for each row execute function public.iman_guard_arrival_sequence();

create function public.iman_booking_sequence_policy_version() returns integer
language sql stable security definer set search_path = public, pg_temp as $$ select 1; $$;
revoke all on function public.iman_guard_arrival_sequence() from public,anon,authenticated;
revoke all on function public.iman_booking_sequence_policy_version() from public,anon,authenticated;
grant execute on function public.iman_booking_sequence_policy_version() to service_role;
notify pgrst, 'reload schema';
commit;
