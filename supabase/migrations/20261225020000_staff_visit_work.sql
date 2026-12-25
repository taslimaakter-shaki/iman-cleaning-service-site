begin;

-- Individual clocks never update the booking's customer-facing team timer.
create table if not exists public.staff_desk_visit_work (
  booking_id text not null,
  visit integer not null check (visit in (1,2)),
  employee_id text not null references public.staff_desk_employees(id),
  phase text not null default 'ready' check (phase in ('ready','traveling','working','break','done')),
  events jsonb not null default '[]'::jsonb,
  primary key (booking_id, visit, employee_id)
);
alter table public.staff_desk_visit_work enable row level security;
revoke all on public.staff_desk_visit_work from public, anon, authenticated;
grant select, insert, update on public.staff_desk_visit_work to service_role;

insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('staff-visit-photos', 'staff-visit-photos', false, 2621440, array['image/jpeg'])
on conflict (id) do nothing;
do $$
begin
  if not exists(select 1 from storage.buckets where id='staff-visit-photos' and public=false) then
    raise exception 'Visit photos require private storage.';
  end if;
end $$;

create or replace function public.staff_desk_log_work(
  p_booking text, p_visit integer, p_employee text, p_session text, p_web boolean,
  p_id uuid, p_action text, p_note text, p_photo uuid, p_last_clock uuid
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item public.staff_desk_visit_work%rowtype;
  next_phase text;
  last_clock uuid;
  event jsonb;
begin
  -- Revalidate and hold these rows through commit, including after a long upload.
  perform 1 from public.staff_desk_employees where id=p_employee and active and
    ((p_web and web_session_hash=p_session and web_session_expires_at>clock_timestamp()) or
     (not p_web and session_hash=p_session and session_expires_at>clock_timestamp())) for share;
  if not found then raise exception 'Session ended. Sign in again.'; end if;
  perform 1 from public.staff_desk_assignments where kind='booking' and task_id=p_booking
    and p_employee=any(employee_ids) for share;
  if not found then raise exception 'This visit is no longer assigned.'; end if;
  perform 1 from public.bookings where id=p_booking and lower(status) not in ('cancelled','canceled','completed','deleted')
    and (p_visit=1 or (p_visit=2 and coalesce(estimate->>'secondVisitSchedule','') <> '')) for share;
  if not found then raise exception 'This visit is unavailable.'; end if;

  insert into public.staff_desk_visit_work(booking_id,visit,employee_id)
    values(p_booking,p_visit,p_employee) on conflict do nothing;
  select * into strict item from public.staff_desk_visit_work
    where booking_id=p_booking and visit=p_visit and employee_id=p_employee for update;
  if p_id is null then raise exception 'Missing update ID.'; end if;
  if item.events @> jsonb_build_array(jsonb_build_object('id',p_id)) then return to_jsonb(item); end if;
  next_phase := item.phase;
  if p_action='note' then
    if coalesce(length(trim(p_note)),0) not between 1 and 2000 then raise exception 'Enter a note of up to 2,000 characters.'; end if;
  elsif p_action in ('before','after') then
    if p_photo is null then raise exception 'Choose a photo.'; end if;
    if (select count(*) from jsonb_array_elements(item.events) e where e->>'action'=p_action) >= 200 then
      raise exception 'You already have 200 photos for this stage.';
    end if;
  else
    select (e->>'id')::uuid into last_clock from jsonb_array_elements(item.events) with ordinality as t(e,n)
      where e->>'action' not in ('note','before','after') order by n desc limit 1;
    next_phase := case
      when p_action='on_the_way' and item.phase='ready' then 'traveling'
      when p_action='clock_in' and item.phase in ('ready','traveling') then 'working'
      when p_action='break_in' and item.phase='working' then 'break'
      when p_action='break_out' and item.phase='break' then 'working'
      when p_action='clock_out' and item.phase='working' then 'done'
    end;
    if next_phase is null or last_clock is distinct from p_last_clock then
      raise exception 'Your work clock changed. Refresh the visit and try again.';
    end if;
  end if;
  event := jsonb_build_object('action',p_action,'at',clock_timestamp(),'id',p_id);
  if p_action='note' then event := event || jsonb_build_object('note',p_note); end if;
  if p_action in ('before','after') then event := event || jsonb_build_object('photo',p_photo); end if;
  update public.staff_desk_visit_work set phase=next_phase, events=item.events || jsonb_build_array(event)
    where booking_id=p_booking and visit=p_visit and employee_id=p_employee returning * into item;
  return to_jsonb(item);
end
$$;
revoke all on function public.staff_desk_log_work(text,integer,text,text,boolean,uuid,text,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.staff_desk_log_work(text,integer,text,text,boolean,uuid,text,text,uuid,uuid) to service_role;
notify pgrst, 'reload schema';
commit;
