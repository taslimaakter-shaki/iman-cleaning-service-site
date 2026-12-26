begin;

-- Updating an existing note must not append an event or change clock history.
create or replace function public.staff_desk_edit_note(
  p_booking text, p_visit integer, p_employee text, p_session text, p_web boolean,
  p_note_id uuid, p_previous text, p_note text
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  item public.staff_desk_visit_work%rowtype;
  position_index integer;
  original jsonb;
begin
  perform 1 from public.staff_desk_employees where id=p_employee and active and is_shift_leader and
    ((p_web and web_session_hash=p_session and web_session_expires_at>clock_timestamp()) or
     (not p_web and session_hash=p_session and session_expires_at>clock_timestamp())) for share;
  if not found then raise exception 'Session ended. Sign in again.'; end if;
  perform 1 from public.staff_desk_assignments where kind='booking' and task_id=p_booking
    and leader_id=p_employee and p_employee=any(employee_ids) for share;
  if not found then raise exception 'Only the assigned shift leader can edit work notes.'; end if;
  perform 1 from public.bookings where id=p_booking and lower(status) not in ('cancelled','canceled','completed','deleted')
    and (p_visit=1 or (p_visit=2 and coalesce(estimate->>'secondVisitSchedule','') <> '')) for share;
  if not found then raise exception 'This visit is unavailable.'; end if;
  if coalesce(length(trim(p_note)),0) not between 1 and 2000 then raise exception 'Enter a note of up to 2,000 characters.'; end if;

  -- Take the same row lock as clock-out, then check the current state.
  select * into item from public.staff_desk_visit_work
    where booking_id=p_booking and visit=p_visit for update;
  if not found or item.phase='done' then raise exception 'Work notes cannot be edited after clock-out.'; end if;
  select (idx-1)::integer, ev into position_index, original
    from jsonb_array_elements(item.events) with ordinality as entries(ev,idx)
    where ev->>'id'=p_note_id::text and ev->>'action'='note';
  if not found then raise exception 'This work note is unavailable.'; end if;
  if original->>'note'=p_note then return to_jsonb(item); end if;
  if original->>'note' is distinct from p_previous then
    raise exception 'This note changed. Cancel your edit and reopen the latest note.';
  end if;
  update public.staff_desk_visit_work set events=jsonb_set(item.events,array[position_index::text],
    original || jsonb_build_object('note',p_note,'editedAt',clock_timestamp(),'editedBy',p_employee),false)
    where booking_id=p_booking and visit=p_visit returning * into item;
  return to_jsonb(item);
end $$;
revoke all on function public.staff_desk_edit_note(text,integer,text,text,boolean,uuid,text,text) from public,anon,authenticated;
grant execute on function public.staff_desk_edit_note(text,integer,text,text,boolean,uuid,text,text) to service_role;

commit;
