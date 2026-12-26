begin;

-- Existing teams stay silent. Only a new pair saved in the CRM can claim a text.
alter table public.staff_desk_assignments
  add column if not exists notice_id uuid,
  add column if not exists notice_status text;

create or replace function public.save_staff_desk_pair(
  p_task_id text, p_employee_ids text[], p_leader text, p_retry boolean default false
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
  prior public.staff_desk_assignments%rowtype;
  changed boolean;
  claim uuid;
begin
  -- Serialize first saves too, so two CRM tabs cannot both send for one pair.
  insert into public.staff_desk_assignments(kind,task_id,employee_ids)
    values('booking',p_task_id,'{}'::text[]) on conflict(kind,task_id) do nothing;
  select * into strict prior from public.staff_desk_assignments
    where kind='booking' and task_id=p_task_id for update;
  perform public.save_staff_desk_team(p_task_id,p_employee_ids,p_leader);
  changed := not (prior.employee_ids @> p_employee_ids and prior.employee_ids <@ p_employee_ids);
  if cardinality(p_employee_ids)=2 and (changed or
      (p_retry and prior.notice_status='failed' and prior.leader_id=p_leader)) then
    claim := gen_random_uuid();
  end if;
  if changed or claim is not null then
    update public.staff_desk_assignments set notice_id=claim,
      notice_status=case when claim is not null then 'sending' else 'not_applicable' end
      where kind='booking' and task_id=p_task_id;
  end if;
  return jsonb_build_object('claim',claim,'changed',changed,'firstTeam',prior.notice_status is null and cardinality(prior.employee_ids)=0);
end $$;
revoke all on function public.save_staff_desk_pair(text,text[],text,boolean) from public,anon,authenticated;
grant execute on function public.save_staff_desk_pair(text,text[],text,boolean) to service_role;

commit;
