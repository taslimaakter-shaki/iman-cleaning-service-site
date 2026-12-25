begin;
set local lock_timeout = '5s';

-- A counter updated in the same transaction as the employee rolls back on
-- duplicate emails and serializes simultaneous hires. Keep inactive IDs reserved.
create table if not exists public.staff_desk_employee_counter (
  singleton boolean primary key default true check (singleton),
  last_number integer not null check (last_number between 0 and 999999)
);
alter table public.staff_desk_employee_counter enable row level security;
revoke all on public.staff_desk_employee_counter from public, anon, authenticated, service_role;
grant select, update on public.staff_desk_employee_counter to service_role;

lock table public.staff_desk_employees in share row exclusive mode;
insert into public.staff_desk_employee_counter as c (singleton, last_number)
  select true, coalesce(max(right(id, 6)::integer), 0) from public.staff_desk_employees
  on conflict (singleton) do update set last_number = greatest(c.last_number, excluded.last_number);

create or replace function public.assign_staff_desk_employee_id()
returns trigger language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  assigned integer;
begin
  -- Honor explicit IDs from the previous server during a rolling deployment.
  if new.id is not null then
    update public.staff_desk_employee_counter
      set last_number = greatest(last_number, right(new.id, 6)::integer) where singleton;
    return new;
  end if;

  update public.staff_desk_employee_counter set last_number = last_number + 1
    where singleton and last_number < 999999 returning last_number into assigned;
  if not found then
    raise exception 'No employee IDs remaining.';
  end if;
  new.id := 'IMAN-' || lpad(assigned::text, 6, '0');
  return new;
end
$$;
revoke all on function public.assign_staff_desk_employee_id() from public, anon, authenticated;
grant execute on function public.assign_staff_desk_employee_id() to service_role;

alter table public.staff_desk_employees alter column id drop default;
create or replace trigger assign_staff_desk_employee_id
  before insert on public.staff_desk_employees
  for each row execute function public.assign_staff_desk_employee_id();
commit;
