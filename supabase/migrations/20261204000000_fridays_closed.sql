-- Close Fridays to new reservations without changing existing appointments.
-- Install before the application release. Earlier readiness RPCs remain valid.
begin;
lock table public.bookings in share row exclusive mode;

create function public.iman_guard_friday_closure()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  prior_active boolean := false;
  prior_visits timestamptz[] := array[]::timestamptz[];
  visit_at timestamptz; visit_day date;
  agreed_confirmation boolean := false;
begin
  if public.iman_booking_busy_period(new) is null then return new; end if;
  if tg_op = 'UPDATE' then
    prior_active := public.iman_booking_busy_period(old) is not null;
    if prior_active then
      prior_visits := array[old.schedule::timestamptz,
        (old.estimate->>'secondVisitSchedule')::timestamptz];
    end if;
  end if;
  for visit_at in select value from unnest(array[new.schedule::timestamptz,
      (new.estimate->>'secondVisitSchedule')::timestamptz]) as visits(value) where value is not null loop
    visit_day := (visit_at at time zone 'America/New_York')::date;
    if extract(isodow from visit_day) <> 5 then continue; end if;
    -- Keep existing Friday starts, including a previously booked second visit.
    if prior_active and visit_at = any(prior_visits) then continue; end if;
    -- An exact confirmation inside an existing agreed arrival window is not
    -- a new booking. The existing scheduling guard still checks that agreement.
    if prior_active then
      agreed_confirmation := coalesce((old.estimate #>> '{arrivalPreference,flexible}')::boolean,false)
        and coalesce(old.estimate #>> '{arrivalPreference,confirmationStatus}','') <> 'confirmed'
        and new.estimate #>> '{arrivalPreference,confirmationStatus}' = 'confirmed'
        and exists(select 1 from unnest(prior_visits) as previous(value)
          where (value at time zone 'America/New_York')::date = visit_day)
        and (visit_at at time zone 'America/New_York')::time between
          (old.estimate #>> '{arrivalPreference,windowStart}')::time and
          (old.estimate #>> '{arrivalPreference,windowEnd}')::time;
      if agreed_confirmation then continue; end if;
    end if;
    raise exception 'We are closed on Fridays. Choose another available date.' using errcode = '23P01';
  end loop;
  return new;
end;
$$;
create trigger aaa_iman_friday_closure_guard before insert or update on public.bookings
  for each row execute function public.iman_guard_friday_closure();

create function public.iman_booking_friday_closure_version() returns integer
language sql stable security definer set search_path = public, pg_temp as $$ select 1; $$;
revoke all on function public.iman_guard_friday_closure() from public,anon,authenticated;
revoke all on function public.iman_booking_friday_closure_version() from public,anon,authenticated;
grant execute on function public.iman_booking_friday_closure_version() to service_role;
notify pgrst, 'reload schema';
commit;
