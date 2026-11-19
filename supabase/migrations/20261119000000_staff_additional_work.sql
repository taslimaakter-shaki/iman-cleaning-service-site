-- Staff-entered pricing and approval. Existing orders retain $80/hour and customer provenance.
begin;
alter table public.iman_additional_work_orders
  add column hourly_rate_cents integer not null default 8000 check (hourly_rate_cents between 1 and 99999999),
  add column approval_history jsonb not null default '[]'::jsonb,
  add column approval_source text not null default 'customer' check (approval_source in ('customer','staff'));
alter table public.iman_additional_work_orders drop column amount_cents;
alter table public.iman_additional_work_orders add column amount_cents integer
  generated always as (round(total_minutes::numeric * hourly_rate_cents / 60)::integer) stored
  check (amount_cents between 50 and 99999999);
create or replace function public.iman_additional_work_prepare_priced(p_booking_id text,p_input jsonb,p_source text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; o public.iman_additional_work_orders; m integer; t integer; r integer; amount numeric;
begin
  perform pg_advisory_xact_lock(hashtextextended('additional-work:'||p_booking_id,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if not found or b.status<>'Completed' or not coalesce((
    b.estimate#>>'{payment,status}' in ('paid','captured','fully_paid') or b.estimate#>>'{payment,remaining,status}'='captured'
  ),false) then raise exception 'Complete and settle the original booking first.' using errcode='P0001'; end if;
  if p_source is null or p_source not in ('staff','customer') then raise exception 'Invalid approval source.'; end if;
  if p_source='staff' and b.estimate#>>'{payment,provider}'='external' then raise exception 'External payments cannot be charged automatically.' using errcode='P0001'; end if;
  r := case when p_source='staff' then (p_input->>'hourly_rate_cents')::integer else 8000 end;
  m := (p_input->>'total_minutes')::integer;
  t := coalesce((p_input->>'team_members')::integer,1);
  if t<1 or m % t <> 0 then raise exception 'Invalid team size or per-person time.'; end if;
  if m is null or m<1 or m>749999 then raise exception 'Invalid additional time.'; end if;
  amount := round(m::numeric*r/60);
  if r is null or r<1 or r>99999999 or amount<50 or amount>99999999 then raise exception 'Enter a valid hourly rate and total between $0.50 and $999,999.99.' using errcode='P0001'; end if;
  select * into o from public.iman_additional_work_orders where booking_id=p_booking_id order by created_at desc,id desc limit 1 for update;
  if o.id is not null and o.status not in ('paid','canceled') then
    if o.approval_source<>p_source or o.status<>'draft' or o.id::text is distinct from p_input->>'id' or o.revision is distinct from (p_input->>'revision')::integer
      then raise exception 'An additional-work request already exists. Refresh to review it.' using errcode='P0001'; end if;
    update public.iman_additional_work_orders set total_minutes=m,team_members=t,hourly_rate_cents=r,revision=revision+1,
      stripe_customer_id=p_input->>'stripe_customer_id',payment_method_id=p_input->>'payment_method_id',
      card_brand=p_input->>'card_brand',card_last4=p_input->>'card_last4',updated_at=now()
      where id=o.id returning * into o;
  else
    if o.id is not null and o.id::text is distinct from p_input->>'previous_id'
      then raise exception 'Review the previous additional-work request before starting another.' using errcode='P0001'; end if;
    insert into public.iman_additional_work_orders(booking_id,total_minutes,team_members,hourly_rate_cents,approval_source,stripe_customer_id,payment_method_id,card_brand,card_last4)
      values(p_booking_id,m,t,r,p_source,p_input->>'stripe_customer_id',p_input->>'payment_method_id',p_input->>'card_brand',p_input->>'card_last4') returning * into o;
  end if;
  return to_jsonb(o);
end $$;
create or replace function public.iman_additional_work_approve_source(p_booking_id text,p_id uuid,p_revision integer,p_text text,p_source text)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.iman_additional_work_orders; b public.bookings;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  if not found or b.status<>'Completed' or not coalesce((b.estimate#>>'{payment,status}' in ('paid','captured','fully_paid') or b.estimate#>>'{payment,remaining,status}'='captured'),false)
    then raise exception 'Complete and settle the original booking first.' using errcode='P0001'; end if;
  select * into o from public.iman_additional_work_orders where id=p_id and booking_id=p_booking_id for update;
  if not found or o.revision<>p_revision then raise exception 'This offer changed. Review and approve it again.' using errcode='P0001'; end if;
  if o.approval_source is distinct from p_source then raise exception 'This order requires approval from its original source.' using errcode='P0001'; end if;
  if p_source='staff' and b.estimate#>>'{payment,provider}'='external' then raise exception 'External payments cannot be charged automatically.' using errcode='P0001'; end if;
  if o.approved_at is not null then return to_jsonb(o); end if;
  if o.status<>'draft' or o.payment_method_id is null or o.stripe_customer_id is null or o.card_last4 is null then raise exception 'Add a valid card before approving.' using errcode='P0001'; end if;
  update public.iman_additional_work_orders set status='approved',approved_at=now(),approval_text=p_text,
    approval_history=approval_history || jsonb_build_array(jsonb_build_object('revision',o.revision,'source',p_source,'approvedAt',now(),'text',p_text,'amountCents',o.amount_cents,'hourlyRateCents',o.hourly_rate_cents,'totalMinutes',o.total_minutes,'teamMembers',o.team_members)),updated_at=now() where id=p_id returning * into o;
  insert into public.iman_additional_work_notifications(order_id,revision,channel,snapshot)
    select o.id,o.revision,c,to_jsonb(o)||jsonb_build_object('customer_name',b.client_name,'email',b.email,'phone',b.phone)
    from unnest(array['email','sms']) c where p_source='customer' on conflict do nothing;
  return to_jsonb(o);
end $$;

create or replace function public.iman_additional_work_prepare(p_booking_id text,p_input jsonb)
returns jsonb language sql security invoker set search_path=public,pg_temp as $$
  select public.iman_additional_work_prepare_priced(p_booking_id,p_input,'customer');
$$;
create or replace function public.iman_additional_work_prepare_staff(p_booking_id text,p_input jsonb)
returns jsonb language sql security invoker set search_path=public,pg_temp as $$
  select public.iman_additional_work_prepare_priced(p_booking_id,p_input,'staff');
$$;
create or replace function public.iman_additional_work_approve(p_booking_id text,p_id uuid,p_revision integer,p_text text)
returns jsonb language sql security invoker set search_path=public,pg_temp as $$
  select public.iman_additional_work_approve_source(p_booking_id,p_id,p_revision,p_text,'customer');
$$;
create or replace function public.iman_additional_work_approve_staff(p_booking_id text,p_id uuid,p_revision integer,p_text text)
returns jsonb language sql security invoker set search_path=public,pg_temp as $$
  select public.iman_additional_work_approve_source(p_booking_id,p_id,p_revision,p_text,'staff');
$$;
revoke all on function public.iman_additional_work_prepare_priced(text,jsonb,text), public.iman_additional_work_prepare_staff(text,jsonb), public.iman_additional_work_approve_source(text,uuid,integer,text,text), public.iman_additional_work_approve_staff(text,uuid,integer,text) from public,anon,authenticated;
grant execute on function public.iman_additional_work_prepare_priced(text,jsonb,text), public.iman_additional_work_prepare_staff(text,jsonb), public.iman_additional_work_approve_source(text,uuid,integer,text,text), public.iman_additional_work_approve_staff(text,uuid,integer,text) to service_role;
-- Queue staff receipts atomically with the first successful payment transition.
create or replace function public.iman_additional_work_staff_receipt()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings;
begin
  if new.approval_source='staff' and new.status='paid' and old.status is distinct from 'paid' then
    select * into b from public.bookings where id=new.booking_id;
    insert into public.iman_additional_work_notifications(order_id,revision,channel,snapshot)
      select new.id,new.revision,c,to_jsonb(new)||jsonb_build_object('customer_name',b.client_name,'email',b.email,'phone',b.phone)
      from unnest(array['email','sms']) c on conflict do nothing;
  end if;
  return new;
end $$;
revoke all on function public.iman_additional_work_staff_receipt() from public,anon,authenticated;
grant execute on function public.iman_additional_work_staff_receipt() to service_role;
create trigger additional_work_staff_receipt after update of status on public.iman_additional_work_orders
  for each row execute function public.iman_additional_work_staff_receipt();
notify pgrst,'reload schema';
commit;
