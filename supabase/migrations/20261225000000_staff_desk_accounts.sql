begin;

-- Existing Staff Desk installations keep their IDs, password hashes and assignments.
create sequence if not exists public.staff_desk_employee_number minvalue 1 maxvalue 999999 no cycle;
create table if not exists public.staff_desk_employees (
  id text primary key default ('IMAN-' || lpad(nextval('public.staff_desk_employee_number')::text, 6, '0'))
    check (id ~ '^IMAN-[0-9]{6}$'),
  name text not null,
  email text not null,
  active boolean not null default true,
  password_hash text,
  setup_hash text unique,
  setup_expires_at timestamptz,
  session_hash text unique,
  session_expires_at timestamptz
);
alter table public.staff_desk_employees add column if not exists role text not null default 'employee'
  check (role in ('employee','manager'));
alter table public.staff_desk_employees
  add column if not exists web_session_hash text unique,
  add column if not exists web_session_expires_at timestamptz;
create unique index if not exists staff_desk_email_ci on public.staff_desk_employees (lower(email));

create table if not exists public.staff_desk_assignments (
  kind text not null check (kind in ('booking','walkthrough')),
  task_id text not null,
  employee_ids text[] not null default '{}',
  primary key(kind, task_id)
);
create index if not exists staff_desk_assignment_employees on public.staff_desk_assignments using gin(employee_ids);

create table if not exists public.staff_desk_limits (
  bucket text primary key,
  window_start timestamptz not null,
  attempts int not null
);

-- Preserve the deployed limiter and its existing attempt history on upgrades.
do $migration$
begin
  if to_regprocedure('public.consume_staff_desk_limit(text,integer)') is null then
    create function public.consume_staff_desk_limit(bucket_key text, maximum integer)
    returns boolean language plpgsql security invoker set search_path=public,pg_temp as $function$
    declare n integer;
    begin
      delete from public.staff_desk_limits where window_start <= now() - interval '15 minutes';
      insert into public.staff_desk_limits as l (bucket, window_start, attempts)
        values (bucket_key, now(), 1)
        on conflict (bucket) do update set attempts = l.attempts + 1 returning attempts into n;
      return n <= maximum;
    end
    $function$;
  end if;
end
$migration$;

-- Only the authenticated CRM admin route can omit the manager session.
-- Lock the manager and assignees before replacing a task's team.
create or replace function public.save_staff_desk_assignment(
  p_kind text, p_task_id text, p_employee_ids text[], p_manager_session text
) returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare n integer;
begin
  if p_manager_session is not null then
    perform 1 from public.staff_desk_employees
      where active and role='manager' and (
        (session_hash=p_manager_session and session_expires_at>now()) or
        (web_session_hash=p_manager_session and web_session_expires_at>now())
      ) for share;
    if not found then return false; end if;
  end if;
  if p_kind not in ('booking','walkthrough') or p_task_id !~ '^[a-zA-Z0-9_-]{1,100}$'
     or p_employee_ids is null or cardinality(p_employee_ids)>20 then
    raise exception 'Invalid Staff Desk assignment.';
  end if;
  perform 1 from public.staff_desk_employees
    where active and id=any(p_employee_ids) order by id for share;
  get diagnostics n = row_count;
  if n <> cardinality(p_employee_ids) then raise exception 'Choose active staff members.'; end if;
  insert into public.staff_desk_assignments(kind,task_id,employee_ids)
    values(p_kind,p_task_id,p_employee_ids)
    on conflict(kind,task_id) do update set employee_ids=excluded.employee_ids;
  return true;
end
$$;

alter table public.staff_desk_employees enable row level security;
alter table public.staff_desk_assignments enable row level security;
alter table public.staff_desk_limits enable row level security;
revoke all on public.staff_desk_employees, public.staff_desk_assignments, public.staff_desk_limits from public,anon,authenticated;
revoke all on sequence public.staff_desk_employee_number from public,anon,authenticated;
revoke all on function public.consume_staff_desk_limit(text,integer), public.save_staff_desk_assignment(text,text,text[],text) from public,anon,authenticated;
grant select,insert,update,delete on public.staff_desk_employees, public.staff_desk_assignments, public.staff_desk_limits to service_role;
grant usage on sequence public.staff_desk_employee_number to service_role;
grant execute on function public.consume_staff_desk_limit(text,integer), public.save_staff_desk_assignment(text,text,text[],text) to service_role;
notify pgrst, 'reload schema';
commit;
