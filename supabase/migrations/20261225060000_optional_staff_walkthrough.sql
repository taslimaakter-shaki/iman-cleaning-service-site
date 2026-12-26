begin;

-- A note or a photo doesn't start the visit. A clock-in by any member of the
-- assigned team does, even if that cleaner has since gone on break or left.
create or replace function public.staff_visit_started(p_booking text)
returns boolean language sql security invoker set search_path=public,pg_temp as $$
  select exists (
    select 1 from public.staff_desk_visit_work
    where booking_id=p_booking and visit=1 and phase in ('working','break','done')
  );
$$;
revoke all on function public.staff_visit_started(text) from public,anon,authenticated;
grant execute on function public.staff_visit_started(text) to service_role;

-- staff_visit_quote_transition holds the booking for update before inserting.
-- A stale walkthrough must not send a revision after a teammate starts on the
-- original plan. If the quote wins the lock first, the clock checks it below.
create or replace function public.staff_visit_before_walkthrough()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if public.staff_visit_started(new.booking_id) then
    raise exception 'A cleaner has already clocked in. Return to the visit and follow the booked plan.';
  end if;
  return new;
end $$;
revoke all on function public.staff_visit_before_walkthrough() from public,anon,authenticated;
grant execute on function public.staff_visit_before_walkthrough() to service_role;
create or replace trigger staff_visit_before_walkthrough
  before insert on public.staff_visit_quotes
  for each row execute function public.staff_visit_before_walkthrough();

-- One answer per booking, independent timers per cleaner. Only the service
-- computes editability and the quote fingerprint from the stored booking.
create or replace function public.staff_desk_walkthrough(
  p_booking text, p_visit integer, p_version text, p_editable boolean, p_start jsonb
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  q public.staff_visit_quotes%rowtype;
  expected jsonb := p_start->'expected';
  state text;
  allowed boolean;
begin
  if p_start is not null then
    -- Quote transitions lock the same booking before updating its decision.
    -- Keep the snapshot stable until the individual clock event commits.
    perform 1 from public.bookings b where b.id=p_booking
      and to_jsonb(b)->>'deleted_at' is null and to_jsonb(b)->>'deletedAt' is null
      and b.schedule::timestamptz=(expected->>'schedule')::timestamptz
      and to_jsonb(b.estimate)=expected->'estimate'
      and to_jsonb(b) @> (expected - 'schedule' - 'estimate') for share;
    if not found then raise exception 'The booking changed. Refresh the visit before clocking in.'; end if;
  end if;

  -- A submitted revision wins over editability, even during authorization
  -- when the estimate is no longer eligible for a new quote.
  select * into q from public.staff_visit_quotes where booking_id=p_booking and p_visit=1;
  state := case
    when q.booking_id is null then case
      when p_visit <> 1 or p_editable is false then 'exempt'
      when p_editable is true and public.staff_visit_started(p_booking) then 'skipped'
      when p_editable is true then 'optional'
      else 'required' end
    when q.version is distinct from p_version then 'outdated'
    when q.status='pending' and q.expires_at<=clock_timestamp() then 'expired'
    when q.status='pending' and q.delivery='failed' then 'failed'
    else q.status end;
  allowed := state in ('optional','skipped','exempt','matched','approved','kept');
  if p_start is null then
    return jsonb_build_object('status',state,'canStart',allowed);
  end if;
  if allowed is not true then
    raise exception 'Clock-in is locked. Refresh the visit to check the walkthrough and customer decision.';
  end if;
  -- Retain all original session, assignment, phase, and retry checks.
  return public.staff_desk_log_work(p_booking,p_visit,p_start->>'employee',p_start->>'session',
    (p_start->>'web')::boolean,(p_start->>'id')::uuid,'clock_in',null,null,(p_start->>'lastClock')::uuid);
end $$;
revoke all on function public.staff_desk_walkthrough(text,integer,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.staff_desk_walkthrough(text,integer,text,boolean,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
