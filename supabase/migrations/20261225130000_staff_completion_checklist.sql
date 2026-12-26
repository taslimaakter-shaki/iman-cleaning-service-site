begin;

-- This report belongs to a single team visit. It never updates the time log,
-- shift credits, booking status or the customer's invoice.
alter table public.staff_desk_visit_work add column if not exists completion jsonb;

create or replace function public.staff_desk_save_completion(
  p_booking text, p_visit integer, p_employee text, p_session text, p_web boolean,
  p_clock uuid, p_previous uuid, p_record jsonb, p_submit boolean
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item public.staff_desk_visit_work%rowtype;
  leader_name text;
  saved jsonb;
begin
  select name into leader_name from public.staff_desk_employees where id=p_employee and active and is_shift_leader and
    ((p_web and web_session_hash=p_session and web_session_expires_at>clock_timestamp()) or
     (not p_web and session_hash=p_session and session_expires_at>clock_timestamp())) for share;
  if not found then raise exception 'Session ended. Sign in again.'; end if;
  perform 1 from public.staff_desk_assignments where kind='booking' and task_id=p_booking
    and leader_id=p_employee and p_employee=any(employee_ids) for share;
  if not found then raise exception 'Only the assigned shift leader can save a checklist.'; end if;
  perform 1 from public.bookings where id=p_booking and lower(status) not in ('cancelled','canceled','deleted')
    and (p_visit=1 or (p_visit=2 and coalesce(estimate->>'secondVisitSchedule','') <> '')) for share;
  if not found then raise exception 'Visit unavailable.'; end if;

  select * into item from public.staff_desk_visit_work where booking_id=p_booking and visit=p_visit for update;
  if not found or item.phase <> 'working' or p_clock is null or
      not (item.events @> jsonb_build_array(jsonb_build_object('action','clock_in','id',p_clock))) then
    raise exception 'Start or resume the shift before completing the checklist.';
  end if;
  if item.completion->>'outdated'='true' then
    if p_submit or p_record->'answers'<>'{}'::jsonb then raise exception 'Reopen the checklist for the approved plan.'; end if;
    item.completion:=item.completion - 'submittedAt' - 'sections';
  end if;
  if item.completion->>'submittedAt' is not null or
      (item.completion->>'version')::uuid is distinct from p_previous then
    raise exception 'Checklist changed. Reopen it to see the latest report.';
  end if;
  if coalesce(jsonb_array_length(p_record->'sections'),0)=0 or
     (item.completion ? 'sections' and item.completion->'sections' is distinct from p_record->'sections') then
    raise exception 'Invalid checklist.';
  end if;
  if p_submit and exists (
    select 1 from jsonb_array_elements(p_record->'sections') s,
      jsonb_array_elements(s->'groups') g, jsonb_array_elements(g->'tasks') t,
      lateral (select p_record->'answers'->>(t->>'id') as answer) a
    where not coalesce(answer='complete' or
      (answer='incomplete' and length(trim(p_record->'reasons'->>(s->>'id')))>0),false)
  ) then raise exception 'Review every task and explain any exceptions.'; end if;

  saved := (p_record - 'submittedAt') || jsonb_build_object('employeeId',p_employee,'employeeName',leader_name,
    'updatedAt',clock_timestamp(),'version',gen_random_uuid());
  if p_submit then saved := saved || jsonb_build_object('submittedAt',clock_timestamp()); end if;
  update public.staff_desk_visit_work set completion=saved where booking_id=p_booking and visit=p_visit;
  return saved;
end $$;

revoke all on function public.staff_desk_save_completion(text,integer,text,text,boolean,uuid,uuid,jsonb,boolean)
  from public,anon,authenticated;
grant execute on function public.staff_desk_save_completion(text,integer,text,text,boolean,uuid,uuid,jsonb,boolean)
  to service_role;
-- Both the wrapper and the lower-level team clock must enforce the same rule.
create or replace function public.staff_desk_check_completion()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if old.completion->>'submittedAt' is null or old.completion->>'outdated'='true'
    or old.completion->>'customerSummary' is distinct from 'true' then
    raise exception 'Submit the cleaning checklist before clocking out.';
  end if;
  return new;
end $$;
create or replace trigger staff_desk_check_completion before update of phase on public.staff_desk_visit_work
  for each row when (old.phase is distinct from 'done' and new.phase='done')
  execute function public.staff_desk_check_completion();

-- An acceptance during work can change the booked rooms and extras. Never
-- present the original checklist as proof of completing the new scope.
create or replace function public.staff_desk_refresh_completion()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  update public.staff_desk_visit_work set completion=completion ||
    jsonb_build_object('outdated',true,'version',gen_random_uuid())
    where booking_id=new.booking_id and visit=1 and phase in ('working','break') and completion is not null;
  return new;
end $$;
create or replace trigger staff_desk_refresh_completion after update of status on public.staff_visit_quotes
  for each row when (new.status='approved' and old.status is distinct from new.status)
  execute function public.staff_desk_refresh_completion();
revoke all on function public.staff_desk_check_completion(), public.staff_desk_refresh_completion()
  from public,anon,authenticated;
grant execute on function public.staff_desk_check_completion(), public.staff_desk_refresh_completion() to service_role;

notify pgrst, 'reload schema';
commit;
