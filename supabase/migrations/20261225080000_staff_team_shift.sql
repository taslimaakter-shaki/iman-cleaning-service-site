begin;

-- The employee designation never grants access to unassigned bookings.
alter table public.staff_desk_employees add column if not exists is_shift_leader boolean not null default false;
alter table public.staff_desk_assignments add column if not exists leader_id text references public.staff_desk_employees(id);
alter table public.staff_desk_visit_work add column if not exists credited_employee_ids text[] not null default '{}';

-- Keep the original row and media keys when leaders change.
-- Fail atomically rather than merging unrelated individual clocks in other installations.
create unique index if not exists staff_desk_one_shift on public.staff_desk_visit_work(booking_id,visit);

create or replace function public.save_staff_desk_team(p_task_id text, p_employee_ids text[], p_leader text)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if cardinality(p_employee_ids)>0 then
    perform 1 from public.staff_desk_employees where id=p_leader and active and is_shift_leader
      and id=any(p_employee_ids) for share;
    if not found then raise exception 'Choose an assigned Shift Leader Cleaner for this booking.'; end if;
  elsif p_leader is not null then
    raise exception 'A shift leader must be assigned to the visit.';
  end if;
  -- The existing RPC validates all active employee IDs and locks the assignment.
  perform public.save_staff_desk_assignment('booking',p_task_id,p_employee_ids,null);
  if exists(select 1 from public.staff_desk_visit_work
    where booking_id=p_task_id and phase in ('working','break')
    and not (credited_employee_ids @> p_employee_ids and credited_employee_ids <@ p_employee_ids)) then
    raise exception 'This shift is in progress. Keep the same team until clock-out.';
  end if;
  update public.staff_desk_assignments set leader_id=p_leader where kind='booking' and task_id=p_task_id;
  return true;
end $$;
revoke all on function public.save_staff_desk_team(text,text[],text) from public,anon,authenticated;
grant execute on function public.save_staff_desk_team(text,text[],text) to service_role;

-- Require handoff before removing a live leader. Clear inactive designations
-- so that a later promotion cannot silently reactivate old assignments.
create or replace function public.staff_desk_release_leader()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if old.is_shift_leader and (not new.active or not new.is_shift_leader) then
    update public.staff_desk_assignments set leader_id=null where leader_id=old.id;
    if exists(select 1 from public.staff_desk_visit_work w join public.staff_desk_assignments a
      on a.kind='booking' and a.task_id=w.booking_id where w.phase in ('working','break')
      and old.id=any(a.employee_ids) and a.leader_id is null) then
      raise exception 'Assign another shift leader before removing the current leader.';
    end if;
  end if;
  return new;
end $$;
create or replace trigger staff_desk_release_leader before update of active,is_shift_leader on public.staff_desk_employees
  for each row execute function public.staff_desk_release_leader();
revoke all on function public.staff_desk_release_leader() from public,anon,authenticated;
grant execute on function public.staff_desk_release_leader() to service_role;

-- Only new submissions require a current leader. A customer may still
-- answer a pending link after a handoff.
create or replace function public.staff_visit_require_leader()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  perform 1 from public.staff_desk_assignments a join public.staff_desk_employees e on e.id=a.leader_id
    where a.kind='booking' and a.task_id=new.booking_id and e.id=new.employee_id
      and e.active and e.is_shift_leader and e.id=any(a.employee_ids) for share;
  if not found then raise exception 'Only the assigned shift leader can submit a walkthrough.'; end if;
  return new;
end $$;
create or replace trigger staff_visit_require_leader before insert on public.staff_visit_quotes
  for each row execute function public.staff_visit_require_leader();
revoke all on function public.staff_visit_require_leader() from public,anon,authenticated;
grant execute on function public.staff_visit_require_leader() to service_role;

-- One credit per employee from the clock-in roster. Only closed work
-- intervals count. Sum before rounding so multiple short breaks stay accurate.
create or replace view public.staff_desk_shift_credits with (security_invoker=true) as
select w.booking_id, w.visit, e.id as employee_id, e.name as employee_name,
  floor(t.seconds / 60)::integer as worked_minutes
from public.staff_desk_visit_work w
cross join lateral (
  select sum(greatest(0,extract(epoch from stop_at-start_at))) filter(where action in ('clock_in','break_out')) as seconds
  from (select ev->>'action' as action, (ev->>'at')::timestamptz as start_at,
    lead((ev->>'at')::timestamptz) over (order by n) as stop_at
    from jsonb_array_elements(w.events) with ordinality as entries(ev,n)
    where ev->>'action' in ('clock_in','break_in','break_out','clock_out')) intervals
) t
join public.staff_desk_employees e on e.id=any(w.credited_employee_ids)
where w.phase='done';
revoke all on public.staff_desk_shift_credits from public,anon,authenticated;
grant select on public.staff_desk_shift_credits to service_role;

create or replace function public.staff_desk_log_work(
  p_booking text, p_visit integer, p_employee text, p_session text, p_web boolean,
  p_id uuid, p_action text, p_note text, p_photo uuid, p_last_clock uuid
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item public.staff_desk_visit_work%rowtype;
  crew text[];
  next_phase text;
  last_clock uuid;
  event jsonb;
begin
  -- Revalidate and hold these rows through commit, including after a long upload.
  perform 1 from public.staff_desk_employees where id=p_employee and active and is_shift_leader and
    ((p_web and web_session_hash=p_session and web_session_expires_at>clock_timestamp()) or
     (not p_web and session_hash=p_session and session_expires_at>clock_timestamp())) for share;
  if not found then raise exception 'Session ended. Sign in again.'; end if;
  select employee_ids into crew from public.staff_desk_assignments where kind='booking' and task_id=p_booking
    and leader_id=p_employee and p_employee=any(employee_ids) for share;
  if not found then raise exception 'Only the assigned shift leader can update this visit.'; end if;
  perform 1 from public.bookings where id=p_booking and lower(status) not in ('cancelled','canceled','completed','deleted')
    and (p_visit=1 or (p_visit=2 and coalesce(estimate->>'secondVisitSchedule','') <> '')) for share;
  if not found then raise exception 'This visit is unavailable.'; end if;

  insert into public.staff_desk_visit_work(booking_id,visit,employee_id)
    values(p_booking,p_visit,p_employee) on conflict do nothing;
  select * into strict item from public.staff_desk_visit_work
    where booking_id=p_booking and visit=p_visit for update;
  if p_id is null then raise exception 'Missing update ID.'; end if;
  if item.events @> jsonb_build_array(jsonb_build_object('id',p_id)) then return to_jsonb(item); end if;
  next_phase := item.phase;
  if p_action='note' then
    if coalesce(length(trim(p_note)),0) not between 1 and 2000 then raise exception 'Enter a note of up to 2,000 characters.'; end if;
  elsif p_action='prep' then
    if coalesce(p_note,'') !~ '^(access|supplies|arrival):[01]$' then raise exception 'Invalid preparation step.'; end if;
  elsif p_action in ('before','after','before_video','after_video') then
    if p_photo is null then raise exception 'Choose a photo or video.'; end if;
    if (select count(*) from jsonb_array_elements(item.events) e where e->>'action'=p_action)  >=
      (case when p_action in ('before_video','after_video') then 10 else 200 end) then
      raise exception 'The upload limit for this stage has been reached.';
    end if;
  else
    select (e->>'id')::uuid into last_clock from jsonb_array_elements(item.events) with ordinality as t(e,n)
      where e->>'action' in ('clock_in','break_in','break_out','clock_out') order by n desc limit 1;
    next_phase := case
      when p_action='clock_in' and item.phase in ('ready','traveling') then 'working'
      when p_action='break_in' and item.phase='working' then 'break'
      when p_action='break_out' and item.phase='break' then 'working'
      when p_action='clock_out' and item.phase='working' then 'done'
    end;
    if next_phase is null or last_clock is distinct from p_last_clock then
      raise exception 'Your work clock changed. Refresh the visit and try again.';
    end if;
  end if;
  event := jsonb_build_object('actorId',p_employee,'action',p_action,'at',clock_timestamp(),'id',p_id);
  if p_action in ('note','prep') then event := event || jsonb_build_object('note',p_note); end if;
  if p_action in ('before','after') then event := event || jsonb_build_object('photo',p_photo); end if;
  if p_action in ('before_video','after_video') then event := event || jsonb_build_object('video',p_photo); end if;
  update public.staff_desk_visit_work set phase=next_phase,
    credited_employee_ids=case when p_action='clock_in' then crew else item.credited_employee_ids end,
    events=item.events || jsonb_build_array(event)
    where booking_id=p_booking and visit=p_visit returning * into item;
  return to_jsonb(item);
end
$$;
revoke all on function public.staff_desk_log_work(text,integer,text,text,boolean,uuid,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.staff_desk_log_work(text,integer,text,text,boolean,uuid,text,text,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
