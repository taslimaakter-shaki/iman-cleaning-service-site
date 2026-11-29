begin;
-- Atomic email claims share the refund row lock. A provider timeout is not
-- retried blindly, and failed document preparation never repeats the refund.
create or replace function public.iman_partial_refund_notice(p_booking_id text,p_id text,p_operation text,p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; history jsonb; o jsonb; idx integer; notice jsonb; token text;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  if not found then raise exception 'Booking not found.'; end if;
  history:=coalesce(b.estimate->'partialRefunds','[]');
  select value,(ordinality-1)::integer into o,idx from jsonb_array_elements(history) with ordinality where value->>'id'=p_id;
  if o is null then raise exception 'Refund not found.'; end if;
  notice:=coalesce(o->'emailReceipt','{}');
  if p_operation='claim' then
    if o->>'status' not in ('succeeded','partially_succeeded') or notice->>'status' in ('sent','sending','uncertain') then
      return jsonb_build_object('claimed',false,'operation',o);
    end if;
    if o->'receiptContext' is null then raise exception 'Refund receipt details are unavailable.'; end if;
    token:=gen_random_uuid()::text;
    notice:=jsonb_build_object('status','sending','claim',token,'attemptedAt',now(),'recipient',b.email);
  elsif p_operation='finish' then
    if notice->>'claim' is distinct from p_payload->>'claim' or notice->>'status' is distinct from 'sending' then return o; end if;
    if coalesce(p_payload#>>'{result,status}','') not in ('sent','failed','uncertain') then raise exception 'Invalid email result.'; end if;
    notice:=notice||jsonb_build_object('status',p_payload#>>'{result,status}',
      'messageId',left(coalesce(p_payload#>>'{result,messageId}',''),160),
      'error',left(coalesce(p_payload#>>'{result,error}',''),300),
      'sentAt',case when p_payload#>>'{result,status}'='sent' then to_jsonb(now()) else 'null'::jsonb end);
  else raise exception 'Invalid receipt operation.'; end if;
  o:=o||jsonb_build_object('emailReceipt',notice);
  history:=jsonb_set(history,array[idx::text],o);
  perform set_config('iman.partial_refund_write','on',true);
  update public.bookings set estimate=estimate||jsonb_build_object('partialRefunds',history) where id=b.id;
  if p_operation='claim' then return jsonb_build_object('claimed',true,'token',token,'email',b.email,'operation',o); end if;
  return o;
end $$;
revoke all on function public.iman_partial_refund_notice(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.iman_partial_refund_notice(text,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
