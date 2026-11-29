begin;

-- Persist the exact allocation before contacting Stripe. A timeout resumes this
-- operation, with the same per-charge idempotency keys, instead of creating one.
create or replace function public.iman_partial_refund_transition(p_booking_id text,p_id text,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; history jsonb; o jsonb; idx integer; parts jsonb; part jsonb; part_idx integer; n integer; succeeded integer; failed integer; pending integer; total bigint;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  if not found then raise exception 'Booking not found.'; end if;
  history:=coalesce(b.estimate->'partialRefunds','[]');
  select value,(ordinality-1)::integer into o,idx from jsonb_array_elements(history) with ordinality where value->>'id'=p_id;
  if p_operation='begin' then
    if o is not null then
      if o->'amountCents' is distinct from p_payload#>'{order,amountCents}' or o->'reason' is distinct from p_payload#>'{order,reason}' then raise exception 'Refund details changed.'; end if;
      return o;
    end if;
    if b.status<>'Completed' then raise exception 'Complete the service before issuing a refund.'; end if;
    if b.estimate#>>'{payment,provider}'='external' or coalesce(b.estimate#>>'{payment,status}','') not in ('paid','captured','fully_paid')
      or coalesce((b.estimate#>>'{payment,remainingCents}')::bigint,0)>0
      or coalesce((b.estimate#>>'{payment,paidCents}')::bigint,0)<coalesce((b.estimate#>>'{payment,totalCents}')::bigint,round((b.estimate->>'total')::numeric*100)) then raise exception 'Collect the full card payment before issuing a refund.'; end if;
    if b.estimate#>'{rescheduling,cancellationOperation}' is not null or b.estimate#>>'{cancellation,cancelledAt}' is not null then raise exception 'Resolve the cancellation payment first.'; end if;
    if exists(select 1 from jsonb_array_elements(coalesce(b.estimate->'addedServices','[]')) x where x->>'status' not in ('captured','canceled','refunded')) then raise exception 'Collect all added-service payments first.'; end if;
    if exists(select 1 from jsonb_array_elements(history) x where x->>'status' not in ('succeeded','failed','partially_succeeded')) then raise exception 'Check the existing refund before starting another.'; end if;
    if b.estimate is distinct from p_payload->'expectedEstimate' then raise exception 'The booking changed. Review the refund again.'; end if;
    if jsonb_array_length(history)>=100 then raise exception 'Review further refunds in Stripe.'; end if;
    o:=p_payload->'order'; parts:=o->'allocations';
    if p_id !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' or o->>'id' is distinct from p_id
      or coalesce((o->>'amountCents')::bigint,0)<1 or (o->>'amountCents')::bigint>99999999
      or length(trim(coalesce(o->>'reason','')))=0 or length(o->>'reason')>500
      or jsonb_typeof(parts) is distinct from 'array' then raise exception 'Invalid refund details.'; end if;
    select count(*),coalesce(sum((x->>'amountCents')::bigint),0) into n,total from jsonb_array_elements(parts) x;
    if n<1 or n>100 or total<>(o->>'amountCents')::bigint
      or exists(select 1 from jsonb_array_elements(parts) x where (x->>'amountCents')::bigint<1 or x->>'status' is distinct from 'unsubmitted' or coalesce(x->>'chargeId','') !~ '^ch_[a-zA-Z0-9_]+$' or coalesce(x->>'paymentIntentId','') !~ '^pi_[a-zA-Z0-9_]+$')
      or (select count(distinct x->>'chargeId') from jsonb_array_elements(parts) x)<>n then raise exception 'Invalid refund allocation.'; end if;
    o:=o||jsonb_build_object('status','processing','createdAt',now(),'updatedAt',now());
    history:=history||jsonb_build_array(o);
  else
    if o is null then raise exception 'Refund not found.'; end if;
    if p_operation='record' then
      parts:=o->'allocations';
      select value,(ordinality-1)::integer into part,part_idx from jsonb_array_elements(parts) with ordinality where value->>'chargeId'=p_payload->>'chargeId';
      if part is null or p_payload->>'status' not in ('succeeded','pending','requires_action','failed','canceled') or coalesce(p_payload->>'refundId','') !~ '^re_[a-zA-Z0-9_]+$' then raise exception 'Invalid refund result.'; end if;
      if part->>'refundId' is not null and part->>'refundId' is distinct from p_payload->>'refundId' then raise exception 'Refund identifier changed.'; end if;
      if part->>'status' in ('succeeded','failed','canceled') and not (
        part->>'status'='succeeded' and coalesce(p_payload->>'verifiedCurrent','')='true' and p_payload->>'status' in ('failed','canceled')
      ) then return o; end if;
      part:=part||jsonb_build_object('refundId',p_payload->>'refundId','status',p_payload->>'status','checkedAt',now());
      parts:=jsonb_set(parts,array[part_idx::text],part);
      select count(*),count(*) filter(where x->>'status'='succeeded'),count(*) filter(where x->>'status' in ('failed','canceled')),count(*) filter(where x->>'status' in ('pending','requires_action'))
        into n,succeeded,failed,pending from jsonb_array_elements(parts) x;
      o:=o||jsonb_build_object('allocations',parts,'lastError','','status',case
        when succeeded=n then 'succeeded' when failed=n then 'failed'
        when succeeded+failed=n then 'partially_succeeded'
        when succeeded+failed+pending=n then 'pending' else 'processing' end);
    elsif p_operation='error' then
      if o->>'status' not in ('succeeded','failed','partially_succeeded') then o:=o||jsonb_build_object('lastError',left(p_payload->>'message',500)); end if;
    else raise exception 'Invalid refund operation.'; end if;
    o:=o||jsonb_build_object('updatedAt',now());
    history:=jsonb_set(history,array[idx::text],o);
  end if;
  perform set_config('iman.partial_refund_write','on',true);
  update public.bookings set estimate=coalesce(estimate,'{}')||jsonb_build_object('partialRefunds',history) where id=b.id;
  return o;
end $$;

create or replace function public.iman_partial_refund_guard()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
  if jsonb_array_length(coalesce(old.estimate->'partialRefunds','[]'))=0 then
    if tg_op='UPDATE' and coalesce(current_setting('iman.partial_refund_write',true),'')<>'on' then new.estimate:=new.estimate-'partialRefunds'; end if;
    if tg_op='DELETE' then return old; end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'Keep the completed booking and its refund history.'; end if;
  if new.status is distinct from 'Completed' or new.estimate#>'{rescheduling,cancellationOperation}' is distinct from old.estimate#>'{rescheduling,cancellationOperation}'
    or new.estimate->'cancellation' is distinct from old.estimate->'cancellation' then raise exception 'This refunded service stays Completed. Use Partial refund for further refunds.'; end if;
  if new.estimate->'payment' is distinct from old.estimate->'payment' or new.estimate->'total' is distinct from old.estimate->'total' then raise exception 'Preserve the original payment history for this refunded booking.'; end if;
  if coalesce(current_setting('iman.partial_refund_write',true),'')<>'on' then
    new.estimate:=coalesce(new.estimate,'{}')||jsonb_build_object('partialRefunds',old.estimate->'partialRefunds');
  end if;
  return new;
end $$;
create trigger aa_iman_partial_refund_guard before update or delete on public.bookings for each row execute function public.iman_partial_refund_guard();
revoke all on function public.iman_partial_refund_transition(text,text,text,jsonb),public.iman_partial_refund_guard() from public,anon,authenticated;
grant execute on function public.iman_partial_refund_transition(text,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
