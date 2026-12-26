begin;

-- Use the current, active shift leader for each booking. Contact information
-- is private to the server. The staff endpoint selects only decision fields.
create or replace view public.staff_desk_plan_decisions with (security_invoker=true) as
  select q.booking_id, q.status, q.decided_at, q.version, a.leader_id, e.email as leader_email
  from public.staff_visit_quotes q
  join public.staff_desk_assignments a on a.task_id=q.booking_id and a.kind='booking'
    and a.leader_id=any(a.employee_ids)
  join public.staff_desk_employees e on e.id=a.leader_id and e.active and e.is_shift_leader
  join public.bookings b on b.id=q.booking_id
  where q.status in ('approved','kept') and q.decided_at is not null
    and lower(b.status) not in ('completed','deleted','cancelled','canceled')
    and to_jsonb(b)->>'deleted_at' is null and to_jsonb(b)->>'deletedAt' is null;
revoke all on public.staff_desk_plan_decisions from public,anon,authenticated;
grant select on public.staff_desk_plan_decisions to service_role;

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
  allowed := state in ('pending','optional','skipped','exempt','matched','approved','kept');
  if p_start is null then
    return jsonb_build_object('status',state,'canStart',allowed);
  end if;
  if allowed is not true then
    raise exception 'Clock-in is locked. Refresh the visit to check the walkthrough and customer decision.';
  end if;
  -- Only a deliberate confirmation lets the team start on the original plan.
  -- If a decision arrives while the prompt is open, require a fresh review.
  if state='pending' and (p_start->'confirmPending') is distinct from 'true'::jsonb then
    raise exception 'The customer has not approved the plan yet. Confirm before clocking in.';
  elsif state<>'pending' and p_start->'confirmPending'='true'::jsonb then
    raise exception 'The customer decision changed. Refresh the visit before clocking in.';
  end if;
  -- Retain all original session, assignment, phase, and retry checks.
  return public.staff_desk_log_work(p_booking,p_visit,p_start->>'employee',p_start->>'session',
    (p_start->>'web')::boolean,(p_start->>'id')::uuid,'clock_in',null,null,(p_start->>'lastClock')::uuid);
end $$;
revoke all on function public.staff_desk_walkthrough(text,integer,text,boolean,jsonb) from public,anon,authenticated;
grant execute on function public.staff_desk_walkthrough(text,integer,text,boolean,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
