begin;

-- All transitions lock the existing booking. No second customer booking is made.
create or replace function public.iman_added_service_transition(p_booking_id text, p_id text, p_operation text, p_payload jsonb default '{}')
returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare b public.bookings; orders jsonb; o jsonb; idx integer; base jsonb; reserved numeric; work numeric; team numeric;
begin
  select * into b from public.bookings where id=p_booking_id for update;
  if not found then raise exception 'Booking not found.'; end if;
  orders:=coalesce(b.estimate->'addedServices','[]');
  select value, (ordinality-1)::integer into o,idx from jsonb_array_elements(orders) with ordinality where value->>'id'=p_id;
  if p_operation='begin' then
    if o is not null then return o; end if;
    if b.status not in ('Confirmed','Cleaner assigned') or b.schedule::timestamptz<=now() then raise exception 'Add services to a confirmed upcoming appointment.'; end if;
    if b.estimate#>>'{payment,provider}'='external' or coalesce(b.estimate#>>'{payment,stripeCustomerId}','')='' or coalesce(b.estimate#>>'{payment,paymentMethodId}','')='' then raise exception 'A saved card is required to place a hold.'; end if;
    if b.estimate->'rescheduling'->'cancellationOperation' is not null or b.estimate#>>'{rescheduling,request,status}' in ('pending','processing','declining') then raise exception 'Resolve the appointment change first.'; end if;
    if b.estimate is distinct from p_payload->'expectedEstimate' or b.schedule::timestamptz is distinct from (p_payload->>'expectedSchedule')::timestamptz then raise exception 'Booking changed. Review the quote again.'; end if;
    if exists(select 1 from jsonb_array_elements(orders) x where x->>'status' not in ('authorized','canceled','refunded')) or b.estimate#>>'{payment,remaining,status}'='captured' then raise exception 'Resolve the existing payment operation first.'; end if;
    if jsonb_array_length(orders)>=20 then raise exception 'Contact support before adding more services.'; end if;
    o:=p_payload->'order';
    if o->>'id'<>p_id or o->>'status'<>'authorizing' or (o->>'amountCents')::integer<=0 or (o->>'workHours')::numeric<=0 or (o->>'durationHours')::numeric<=0 then raise exception 'Invalid added service.'; end if;
    orders:=orders||jsonb_build_array(o);
  else
    if o is null then raise exception 'Added service not found.'; end if;
    if p_operation='patch' then
      if not (p_payload->'expectedStatuses' ? (o->>'status')) then raise exception 'The payment changed. Refresh before retrying.'; end if;
      if p_payload->'patch' ?| array['id','quote','amountCents','workHours','durationHours','stripeCustomerId','paymentMethodId','createdAt'] then raise exception 'The approved quote cannot be changed.'; end if;
      o:=o||(p_payload->'patch');
      if o->>'status' not in ('authorizing','authorized','authorization_failed','capturing','captured','canceling','canceled','refunded') then raise exception 'Invalid payment state.'; end if;
    elsif p_operation='claim_notice' then
      if o->>'status'<>'authorized' or o->>'confirmedAt' is null then raise exception 'Authorize the added service first.'; end if;
      if o#>>array['notices',p_payload->>'channel','status'] in ('sending','sent','uncertain','skipped') then return null; end if;
      o:=jsonb_set(o,'{notices}',coalesce(o->'notices','{}')||jsonb_build_object(p_payload->>'channel',jsonb_build_object('status','sending','attemptedAt',now())));
    elsif p_operation='finish_notice' then
      if o#>>array['notices',p_payload->>'channel','status']<>'sending' then return o; end if;
      o:=jsonb_set(o,array['notices',p_payload->>'channel'],p_payload->'result');
    else raise exception 'Invalid added-service operation.'; end if;
    orders:=jsonb_set(orders,array[idx::text],o);
  end if;
  base:=coalesce(b.estimate->'addedServicesBase',jsonb_build_object(
    'manHours',coalesce((b.estimate->>'manHours')::numeric,0),
    'teamHours',coalesce((b.estimate->>'teamHours')::numeric,2),
    'calendarReservationHours',coalesce((b.estimate->>'calendarReservationHours')::numeric,(b.estimate->>'teamHours')::numeric,2)));
  select coalesce(sum((x->>'durationHours')::numeric),0) into reserved from jsonb_array_elements(orders) x where x->>'status' not in ('canceled','refunded');
  select coalesce(sum((x->>'workHours')::numeric),0),coalesce(sum((x->>'durationHours')::numeric),0) into work,team from jsonb_array_elements(orders) x where x->>'confirmedAt' is not null and x->>'status' not in ('canceled','refunded');
  perform set_config('iman.added_service_write','on',true);
  update public.bookings set estimate=coalesce(estimate,'{}')||jsonb_build_object('addedServices',orders,'addedServicesBase',base,
    'calendarReservationHours',(base->>'calendarReservationHours')::numeric+reserved,
    'manHours',(base->>'manHours')::numeric+work,'teamHours',(base->>'teamHours')::numeric+team) where id=b.id;
  -- The existing calendar trigger validates the expanded reservation atomically.
  return o;
end $$;

create or replace function public.iman_added_service_guard()
returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
declare orders jsonb:=coalesce(old.estimate->'addedServices','[]');
begin
  if tg_op='DELETE' then
    if exists(select 1 from jsonb_array_elements(orders) x where x->>'status' not in ('canceled','refunded')) then raise exception 'Resolve added-service payments before deleting this booking.'; end if;
    return old;
  end if;
  if jsonb_array_length(orders)=0 then return new; end if;
  if coalesce(current_setting('iman.added_service_write',true),'')<>'on' then
    -- Older asynchronous writers must not overwrite the durable payment ledger.
    new.estimate:=coalesce(new.estimate,'{}')||jsonb_build_object('addedServices',orders);
    if exists(select 1 from jsonb_array_elements(orders) x where x->>'status' not in ('canceled','refunded')) then
      new.estimate:=new.estimate||jsonb_build_object('addedServicesBase',old.estimate->'addedServicesBase',
        'calendarReservationHours',old.estimate->'calendarReservationHours','manHours',old.estimate->'manHours','teamHours',old.estimate->'teamHours');
      -- Exact arrival can still be confirmed within the existing date/window.
      -- The calendar trigger rechecks the entire extended appointment.
      if new.schedule is distinct from old.schedule and not coalesce((
        old.estimate#>>'{arrivalPreference,flexible}'='true' and new.estimate#>>'{arrivalPreference,confirmationStatus}'='confirmed'
        and (new.schedule::timestamptz at time zone 'America/New_York')::date=(old.schedule::timestamptz at time zone 'America/New_York')::date
      ),false) then raise exception 'Remove added services before rescheduling, then quote them for the new appointment.'; end if;
      if new.service is distinct from old.service or new.estimate->'total' is distinct from old.estimate->'total'
        or new.estimate->'cleanerCount' is distinct from old.estimate->'cleanerCount'
        or new.estimate->'units' is distinct from old.estimate->'units'
        or new.estimate#>'{payment,totalCents}' is distinct from old.estimate#>'{payment,totalCents}'
      then raise exception 'Remove added services before changing the original service, team or price.'; end if;
    else
      -- Once every addition is removed, normal scope/time edits are allowed.
      -- A future addition must snapshot that newly edited appointment.
      new.estimate:=new.estimate-'addedServicesBase';
    end if;
  end if;
  if new.status='Completed' and old.status is distinct from 'Completed' and exists(select 1 from jsonb_array_elements(new.estimate->'addedServices') x where x->>'status' not in ('captured','canceled','refunded')) then raise exception 'Collect or remove all added services before completing the booking.'; end if;
  if new.status='Cancelled' and old.status is distinct from 'Cancelled' and exists(select 1 from jsonb_array_elements(new.estimate->'addedServices') x where x->>'status' not in ('canceled','refunded')) then raise exception 'Release or refund added-service payments before cancelling.'; end if;
  return new;
end $$;
create trigger aaa_iman_added_service_guard before update or delete on public.bookings for each row execute function public.iman_added_service_guard();
revoke all on function public.iman_added_service_transition(text,text,text,jsonb),public.iman_added_service_guard() from public,anon,authenticated;
grant execute on function public.iman_added_service_transition(text,text,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
