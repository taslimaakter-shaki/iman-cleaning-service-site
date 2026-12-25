begin;

-- This is a separate, private visit record. Existing invoice, payment and
-- agreement snapshots must not be overwritten by a cleaner's edits.
create table if not exists public.staff_visit_quotes (
  booking_id text primary key references public.bookings(id),
  version text not null,
  employee_id text not null,
  snapshot jsonb not null,
  status text not null,
  token_hash text unique,
  delivery text not null default 'none',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '2 hours'),
  decided_at timestamptz,
  priorities text not null default '',
  grease_acknowledged boolean not null default false
);
alter table public.staff_visit_quotes
  add column if not exists order_id text,
  add column if not exists payment_failed boolean not null default false,
  add column if not exists invoice_status text not null default 'none',
  drop constraint if exists staff_visit_quotes_status_check;
alter table public.staff_visit_quotes add constraint staff_visit_quotes_status_check
  check(status in ('matched','pending','processing','approved','kept'));
alter table public.staff_visit_quotes enable row level security;
revoke all on public.staff_visit_quotes from public, anon, authenticated;
grant select, insert, update on public.staff_visit_quotes to service_role;

create or replace function public.staff_visit_quote_transition(
  p_booking text, p_expected jsonb, p_version text, p_operation text, p_data jsonb
) returns public.staff_visit_quotes language plpgsql security invoker set search_path = public,pg_temp as $$
declare
  result public.staff_visit_quotes%rowtype;
  emp text := p_data->>'employee';
  b public.bookings%rowtype;
  change_cents integer;
  charge jsonb := p_data->'order';
  payment_patch jsonb := p_data->'patch';
begin
  if p_operation in ('matched','pending') then
    perform 1 from public.staff_desk_employees where id=emp and active and
      (( (p_data->>'web')::boolean and web_session_hash=p_data->>'session' and web_session_expires_at>clock_timestamp()) or
       (not (p_data->>'web')::boolean and session_hash=p_data->>'session' and session_expires_at>clock_timestamp())) for share;
    if not found then raise exception 'Sign in again.'; end if;
    perform 1 from public.staff_desk_assignments where kind='booking' and task_id=p_booking and emp=any(employee_ids) for share;
    if not found then raise exception 'This visit is no longer assigned.'; end if;
  end if;
  -- Recheck the same booking version after taking the lock, even on customer approval.
  select * into b from public.bookings x where x.id=p_booking and lower(x.status) not in ('cancelled','canceled','completed','deleted')
    and to_jsonb(x)->>'deleted_at' is null and to_jsonb(x)->>'deletedAt' is null
    and x.schedule::timestamptz=(p_expected->>'schedule')::timestamptz
    and to_jsonb(x.estimate)=p_expected->'estimate'
    and to_jsonb(x) @> (p_expected - 'schedule' - 'estimate') for update;
  if not found then raise exception 'The booking changed. Refresh before continuing.'; end if;

  if p_operation in ('matched','pending') then
    insert into public.staff_visit_quotes(booking_id,version,employee_id,snapshot,status,token_hash,delivery)
      values(p_booking,p_version,emp,p_data->'snapshot',p_operation,p_data->>'tokenHash',
        case when p_operation='pending' then 'sending' else 'none' end)
      on conflict do nothing returning * into result;
  elsif p_operation in ('reserve','approved','kept') then
    -- The row lock makes keep vs approve and simultaneous approvals exclusive.
    select * into result from public.staff_visit_quotes where booking_id=p_booking
      and version=p_version and status='pending' and token_hash=p_data->>'tokenHash'
      and expires_at>clock_timestamp() for update;
    if not found then raise exception 'This quote was already reviewed or expired.'; end if;
    change_cents := (result.snapshot#>>'{comparison,revised,total}')::integer -
                    (result.snapshot#>>'{comparison,original,total}')::integer;
    if p_operation <> 'kept' then
      if (result.snapshot#>>'{comparison,grease}')::boolean and (p_data->>'grease') is distinct from 'true'
        then raise exception 'Review the grease removal notice before approving.'; end if;
      if b.status not in ('Confirmed','Cleaner assigned','In progress') or
         b.estimate#>>'{rescheduling,request,status}' in ('pending','processing','declining') or
         b.estimate#>>'{rescheduling,cancellationOperation}' is not null
        then raise exception 'The booking needs an office review.'; end if;
    end if;
    if p_operation='reserve' then
      if change_cents <= 0 or result.payment_failed or charge->>'id' is null or
         charge->>'kind' is distinct from 'visit_revision' or charge->>'status' is distinct from 'authorizing' or
         (charge->>'amountCents')::integer is distinct from change_cents or
         charge->>'stripeCustomerId' is distinct from b.estimate#>>'{payment,stripeCustomerId}' or
         charge->>'paymentMethodId' is distinct from b.estimate#>>'{payment,paymentMethodId}' or
         exists(select 1 from jsonb_array_elements(b.estimate->'addedServices') x where x->>'status' not in ('refunded','canceled'))
        then raise exception 'Check the saved card and quote with the office.'; end if;
      -- Reserve the calendar extension before contacting Stripe. Use the same
      -- ledger, guards and completion/cancellation paths as other added work.
      perform set_config('iman.added_service_write','on',true);
      update public.bookings set estimate=jsonb_set(estimate-'addedServicesBase','{addedServices}',
        coalesce(estimate->'addedServices','[]') || jsonb_build_array(charge)) where id=p_booking;
      perform public.iman_added_service_transition(p_booking,charge->>'id','patch',
        '{"expectedStatuses":["authorizing"],"patch":{}}'::jsonb);
    elsif p_operation='approved' then
      if change_cents > 0 or (p_data#>>'{estimate,payment,totalCents}')::integer is distinct from
        (result.snapshot#>>'{comparison,revised,total}')::integer then raise exception 'Verify the revised price.'; end if;
      update public.bookings set estimate=p_data->'estimate' where id=p_booking;
    end if;
    update public.staff_visit_quotes set status=case when p_operation='reserve' then 'processing' else p_operation end,
      order_id=charge->>'id', decided_at=clock_timestamp(),
      version=case when p_operation='approved' then p_data->>'version' else version end,
      invoice_status=case when p_operation='approved' then 'preparing' else 'none' end,
      priorities=case when p_operation='kept' then coalesce(p_data->>'priorities','') else '' end,
      grease_acknowledged=p_operation<>'kept' and coalesce((p_data->>'grease')::boolean,false)
      where booking_id=p_booking returning * into result;
  elsif p_operation in ('authorized','declined') then
    select * into result from public.staff_visit_quotes where booking_id=p_booking and version=p_version
      and status='processing' and order_id=p_data->>'orderId' for update;
    if not found then raise exception 'This authorization is already resolved.'; end if;
    if p_operation='authorized' and (payment_patch->>'status' is distinct from 'authorized' or
       payment_patch->>'paymentIntentId' is null or payment_patch->>'confirmedAt' is null)
      then raise exception 'Check the authorization.'; end if;
    if p_operation='declined' then
      payment_patch:=payment_patch||jsonb_build_object('status','canceled','canceledAt',clock_timestamp());
    end if;
    perform public.iman_added_service_transition(p_booking,result.order_id,'patch',
      jsonb_build_object('expectedStatuses',jsonb_build_array('authorizing'),'patch',payment_patch));
    update public.staff_visit_quotes set
      status=case when p_operation='authorized' then 'approved' else 'pending' end,
      decided_at=case when p_operation='authorized' then decided_at end,
      payment_failed=p_operation='declined',
      version=case when p_operation='authorized' then p_data->>'version' else version end,
      invoice_status=case when p_operation='authorized' then 'preparing' else 'none' end
      where booking_id=p_booking returning * into result;
  end if;
  if result.booking_id is null then raise exception 'This quote was already reviewed or expired. Refresh to see the latest decision.'; end if;
  return result;
end $$;

revoke all on function public.staff_visit_quote_transition(text,jsonb,text,text,jsonb) from public, anon, authenticated;
grant execute on function public.staff_visit_quote_transition(text,jsonb,text,text,jsonb) to service_role;
-- Close outstanding links under the same booking lock before checkout or
-- cancellation starts. A simultaneous approval either wins first (requiring
-- a fresh booking read) or can no longer initiate a payment.
create or replace function public.staff_visit_quote_close(p_booking text, p_estimate jsonb)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare q public.staff_visit_quotes%rowtype;
begin
  perform 1 from public.bookings where id=p_booking and estimate=p_estimate for update;
  if not found then raise exception 'Booking changed. Refresh before closing this visit.'; end if;
  select * into q from public.staff_visit_quotes where booking_id=p_booking for update;
  if q.status='processing' then raise exception 'Check the pending visit authorization first.'; end if;
  if q.status='pending' then
    update public.staff_visit_quotes set expires_at=least(expires_at,clock_timestamp()) where booking_id=p_booking;
  end if;
end $$;
revoke all on function public.staff_visit_quote_close(text,jsonb) from public,anon,authenticated;
grant execute on function public.staff_visit_quote_close(text,jsonb) to service_role;

-- While the bank is responding, keep the customer and source quote stable.
-- A stale asynchronous write must also never restore a higher pre-revision total.
create or replace function public.iman_visit_billing_guard()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if old.estimate ? 'visitRevision' and new.estimate->'visitRevision' is distinct from old.estimate->'visitRevision'
    then raise exception 'Refresh this booking to load the approved quote.'; end if;
  if exists(select 1 from jsonb_array_elements(old.estimate->'addedServices') x
            where x->>'kind'='visit_revision' and x->>'status'='authorizing')
    and (new.schedule is distinct from old.schedule or new.address is distinct from old.address or
         new.phone is distinct from old.phone or new.email is distinct from old.email or
         new.client_name is distinct from old.client_name or
         new.estimate->'eligibility' is distinct from old.estimate->'eligibility' or
         new.estimate#>'{payment,paymentMethodId}' is distinct from old.estimate#>'{payment,paymentMethodId}' or
         new.estimate#>'{payment,stripeCustomerId}' is distinct from old.estimate#>'{payment,stripeCustomerId}')
    then raise exception 'Finish checking the visit authorization first.'; end if;
  return new;
end $$;
drop trigger if exists iman_visit_billing_guard on public.bookings;
create trigger iman_visit_billing_guard before update on public.bookings
  for each row execute function public.iman_visit_billing_guard();
revoke all on function public.iman_visit_billing_guard() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
