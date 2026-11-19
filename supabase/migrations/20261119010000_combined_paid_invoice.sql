-- Keep original invoice delivery separate from completion, with atomic claims.
begin;
create or replace function public.iman_completion_invoice_plan(p_booking_id text)
returns void language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  if not found or b.status='Cancelled' then raise exception 'Booking is not available.'; end if;
  if b.estimate#>>'{completionReceipt,status}' in ('sending','uncertain') then
    raise exception 'The original invoice is already processing. Check its delivery before adding work.';
  end if;
  update public.bookings set estimate=jsonb_set(coalesce(estimate,'{}'),'{additionalWork}',
    coalesce(estimate->'additionalWork','{}')||jsonb_build_object('staffPlanned',true)) where id=p_booking_id;
end $$;

create or replace function public.iman_completion_invoice_claim(p_booking_id text,p_abandon boolean default false)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; prior jsonb; receipt jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('additional-work:'||p_booking_id,0));
  select * into b from public.bookings where id=p_booking_id for update;
  if not found or b.status<>'Completed' then raise exception 'Complete the booking before sending its invoice.'; end if;
  if coalesce((b.estimate#>>'{payment,totalCents}')::numeric,(b.estimate->>'total')::numeric*100,0)<=0
    or coalesce((b.estimate#>>'{payment,paidCents}')::numeric,0)<coalesce((b.estimate#>>'{payment,totalCents}')::numeric,(b.estimate->>'total')::numeric*100)
    or coalesce((b.estimate#>>'{payment,remainingCents}')::numeric,0)>0
    then raise exception 'The original booking must be paid in full.'; end if;
  if p_abandon then
    if exists(select 1 from public.iman_additional_work_orders where booking_id=p_booking_id and status<>'canceled')
      then raise exception 'Discard unapproved drafts or resolve existing payments before sending the original invoice.'; end if;
    b.estimate:=jsonb_set(b.estimate,'{additionalWork}',coalesce(b.estimate->'additionalWork','{}')||jsonb_build_object('staffPlanned',false));
    update public.bookings set estimate=b.estimate where id=p_booking_id;
  end if;
  prior:=coalesce(b.estimate->'completionReceipt','{}');
  if prior->>'status'='sent' or coalesce(prior->>'sentAt','')<>'' then
    return jsonb_build_object('claimed',false,'receipt',prior||jsonb_build_object('status','already_sent','sent',true));
  end if;
  if prior->>'status' in ('sending','uncertain') then return jsonb_build_object('claimed',false,'receipt',prior); end if;
  if coalesce((b.estimate#>>'{additionalWork,staffPlanned}')::boolean,false)
    or exists(select 1 from public.iman_additional_work_orders where booking_id=p_booking_id and approval_source='staff' and status<>'canceled') then
    return jsonb_build_object('claimed',false,'receipt',jsonb_build_object('status','awaiting_additional_work','sent',false));
  end if;
  receipt:=jsonb_build_object('status','sending','claim',gen_random_uuid()::text,'lastAttemptAt',now());
  update public.bookings set estimate=jsonb_set(b.estimate,'{completionReceipt}',receipt) where id=p_booking_id;
  return jsonb_build_object('claimed',true,'booking',to_jsonb(b),'receipt',receipt);
end $$;

create or replace function public.iman_completion_invoice_finish(p_booking_id text,p_claim text,p_result jsonb)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; receipt jsonb;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  receipt:=coalesce(b.estimate->'completionReceipt','{}');
  if receipt->>'claim' is distinct from p_claim or receipt->>'status'<>'sending' then return receipt; end if;
  if p_result->>'status' not in ('sent','failed','skipped','uncertain') then raise exception 'Invalid invoice result.'; end if;
  receipt:=receipt||p_result||jsonb_build_object('sentAt',case when p_result->>'status'='sent' then to_jsonb(now()) else 'null'::jsonb end);
  update public.bookings set estimate=jsonb_set(estimate,'{completionReceipt}',receipt) where id=p_booking_id;
  return receipt;
end $$;
revoke all on function public.iman_completion_invoice_plan(text), public.iman_completion_invoice_claim(text,boolean), public.iman_completion_invoice_finish(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.iman_completion_invoice_plan(text), public.iman_completion_invoice_claim(text,boolean), public.iman_completion_invoice_finish(text,text,jsonb) to service_role;

-- Freeze the booking and every paid additional order with the successful charge.
-- Delivery retries never reprice the booking or pick up later charges.
create or replace function public.iman_additional_work_staff_receipt()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; paid_orders jsonb;
begin
  if new.approval_source='staff' and new.status='paid' and old.status is distinct from 'paid' then
    select * into b from public.bookings where id=new.booking_id;
    select coalesce(jsonb_agg(to_jsonb(o) order by created_at,id),'[]') into paid_orders
      from public.iman_additional_work_orders o where booking_id=new.booking_id and status='paid';
    insert into public.iman_additional_work_notifications(order_id,revision,channel,snapshot)
      select new.id,new.revision,c,to_jsonb(new)||jsonb_build_object('customer_name',b.client_name,'email',b.email,'phone',b.phone,
        'invoice_booking',to_jsonb(b),'invoice_orders',paid_orders)
      from unnest(array['email','sms']) c on conflict do nothing;
  end if;
  return new;
end $$;
create or replace function public.iman_additional_work_complete(p_booking_id text,p_order_id uuid)
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare o public.iman_additional_work_orders; entries jsonb; last_entry jsonb; n integer; applied boolean := false;
begin
  select * into o from public.iman_additional_work_orders where id=p_order_id and booking_id=p_booking_id for update;
  if not found then raise exception 'Additional-work order not found.'; end if;
  if o.status<>'paid' then raise exception 'Additional work must be paid before completion.'; end if;
  entries := coalesce(o.time_tracking->'entries','[]'::jsonb);
  n := jsonb_array_length(entries);
  last_entry := case when n>0 then entries->(n-1) else null end;
  if last_entry is null or last_entry->>'clockOutAt' is null then raise exception 'Clock out additional work before marking it completed.'; end if;
  if o.approval_source='staff' then
    if o.completed_at is not null then return to_jsonb(o)||jsonb_build_object('completionTransitionApplied',false); end if;
    update public.iman_additional_work_orders set completed_at=now(),completion_invoice_status='skipped',
      completion_invoice_error='Combined invoice is delivered with the payment confirmation.',updated_at=now()
      where id=o.id returning * into o;
    return to_jsonb(o)||jsonb_build_object('completionTransitionApplied',true);
  end if;
  if o.completion_invoice_status='sent' then return to_jsonb(o)||jsonb_build_object('completionTransitionApplied',false); end if;
  if o.completion_invoice_status='sending' and o.completion_invoice_attempted_at > now()-interval '5 minutes'
    then return to_jsonb(o)||jsonb_build_object('completionTransitionApplied',false); end if;
  update public.iman_additional_work_orders set completed_at=coalesce(completed_at,now()),completion_invoice_status='sending',
    completion_invoice_attempted_at=now(),completion_invoice_error=null,updated_at=now()
    where id=o.id returning * into o;
  applied := true;
  return to_jsonb(o)||jsonb_build_object('completionTransitionApplied',applied);
end $$;
revoke all on function public.iman_additional_work_complete(text,uuid) from public,anon,authenticated;
grant execute on function public.iman_additional_work_complete(text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
