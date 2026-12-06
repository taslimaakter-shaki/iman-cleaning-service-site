-- Unpaid checkout attempts never reserve an appointment. Install before the
-- application release. Preserve customer records and all confirmed reservations.
begin;
lock table public.bookings in share row exclusive mode;
create temporary table iman_paid_calendar_before on commit drop as
  select count(*) as n, md5(string_agg(md5(to_jsonb(b)::text), '' order by id)) as fingerprint
  from public.bookings b;

create or replace function public.iman_booking_busy_period(b public.bookings)
returns tstzrange language plpgsql stable set search_path = public, pg_temp as $$
declare
  hours numeric;
  starts timestamptz;
begin
  -- Payment attempts never reserve capacity, regardless of their state or age.
  if b.status not in ('Confirmed', 'Cleaner assigned', 'In progress', 'Completed') then return null; end if;
  hours := coalesce(nullif(b.estimate ->> 'calendarReservationHours', '')::numeric,
                    nullif(b.estimate ->> 'teamHours', '')::numeric,
                    nullif(b.estimate ->> 'hours', '')::numeric, 2);
  if hours <= 0 or hours > 200 or hours = 'NaN'::numeric then
    raise exception 'Enter a valid appointment duration.' using errcode = '22023';
  end if;
  starts := b.schedule::timestamptz;
  if not isfinite(starts) then
    raise exception 'Enter a valid appointment start time.' using errcode = '22023';
  end if;
  return tstzrange(starts, starts + hours * interval '1 hour' + interval '3 hours', '[)');
end;
$$;

create or replace function public.iman_payment_order(p_action text, p_id uuid, p_data jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare o public.booking_payment_orders; b public.bookings; held jsonb; attempt_id uuid;
begin
 -- Same lock order as every booking write. Payment ownership stays atomic.
 update public.booking_calendar_mutex set revision=revision+1 where id=1;
 if p_action='prepare' then
  select * into b from public.bookings where id=p_data->>'bookingId' for update;
  if not found or b.status <> 'New' then raise exception 'This booking is no longer awaiting payment.'; end if;
  held:=b.estimate->'calendarReservation';
  if coalesce(held->>'state','') not in ('draft','released','') then raise exception 'A payment is already in progress. Reopen your payment page.'; end if;
  if coalesce(held->>'state','')='' then update public.bookings set estimate=jsonb_set(estimate,'{calendarReservation}','{"state":"draft"}'::jsonb) where id=b.id; end if;
  insert into public.booking_payment_orders(id,booking_id,draft,snapshot) values(p_id,b.id,p_data->'draft',public.iman_payment_snapshot(b)) returning * into o;
  return to_jsonb(o);
 end if;
 select * into o from public.booking_payment_orders where id=p_id for update;
 if not found then raise exception 'Payment link was not found.'; end if;
 select * into b from public.bookings where id=o.booking_id for update;
 if p_action='acquire' then
  if o.state='paid' then return to_jsonb(o); end if;
  if b.status <> 'New' then raise exception 'This booking is no longer awaiting payment.'; end if;
  if public.iman_payment_snapshot(b) <> o.snapshot then raise exception 'This quote changed. Reopen your booking link.'; end if;
  if o.created_at < now()-interval '24 hours' then raise exception 'This payment link expired. Reopen your booking link.'; end if;
  if o.state in ('creating','ready','processing','requires_action') then return to_jsonb(o)||'{"acquired":false}'::jsonb; end if;
  held:=b.estimate->'calendarReservation';
  if coalesce(held->>'state','') not in ('draft','released','') then raise exception 'A payment is already in progress for this booking.'; end if;
  if coalesce(b.estimate->>'savedQuoteId','') <> '' and exists(
   select 1 from public.bookings other where other.id<>b.id and other.estimate->>'savedQuoteId'=b.estimate->>'savedQuoteId'
    and (other.status in ('Confirmed','Cleaner assigned','In progress','Completed') or (other.status='New' and other.estimate->'calendarReservation'->>'state' in ('creating','open')))
  ) then raise exception 'A payment is already in progress or received for this quote.'; end if;
  attempt_id:=(p_data->>'attempt')::uuid;
  -- Track this payment attempt only. New bookings do not reserve capacity.
  update public.bookings set estimate=jsonb_set(estimate,'{calendarReservation}',jsonb_build_object('state','creating','attempt',attempt_id,'paymentOrderId',o.id,'startedAt',now())) where id=b.id;
  update public.booking_payment_orders set state='creating',attempt=attempt_id,confirmation_token=p_data->>'confirmationToken',intent_id=null,started_at=now(),updated_at=now() where id=o.id returning * into o;
  return to_jsonb(o)||'{"acquired":true}'::jsonb;
 elsif p_action='attach' then
  if o.attempt::text <> p_data->>'attempt' or o.state not in ('creating','ready') or b.status<>'New'
   or b.estimate->'calendarReservation'->>'attempt' <> o.attempt::text then raise exception 'Payment attempt changed.'; end if;
  if o.intent_id is not null and o.intent_id <> p_data->>'intentId' then raise exception 'Payment attempt already has an intent.'; end if;
  update public.booking_payment_orders set intent_id=p_data->>'intentId',customer_id=p_data->>'customerId',state='ready',updated_at=now() where id=o.id returning * into o;
 elsif p_action='record' then
  if o.attempt::text <> p_data->>'attempt' or o.intent_id is distinct from p_data->>'intentId' then return to_jsonb(o); end if;
  if o.state='paid' then return to_jsonb(o); end if;
  if p_data->>'status'='succeeded' then
   if b.estimate->'calendarReservation'->>'attempt' <> o.attempt::text then raise exception 'Paid reservation needs review.'; end if;
   begin
    update public.bookings set status=case when status='New' then 'Confirmed' else status end where id=b.id;
   exception when exclusion_violation then
    -- Stripe has received payment, but a competing paid booking won the time.
    -- Keep the payment recorded and use the existing paid-conflict follow-up.
    update public.bookings set estimate=jsonb_set(estimate,'{schedulingConflict}',
      jsonb_build_object('status','pending','detectedAt',now(),'requestedSchedule',schedule)),
      notes=coalesce(notes,'')||E'\nPAID BOOKING CONFLICT: Call customer to arrange a new appointment.'
      where id=b.id and status='New';
   end;
   update public.booking_payment_orders set state='paid',confirmation_token=null,updated_at=now() where id=o.id returning * into o;
  elsif p_data->>'status'='canceled' then
   update public.bookings set estimate=jsonb_set(estimate,'{calendarReservation}',(estimate->'calendarReservation')||jsonb_build_object('state','released','releasedAt',now()))
    where id=b.id and status='New' and estimate->'calendarReservation'->>'attempt'=o.attempt::text;
   update public.booking_payment_orders set state='cancelled',confirmation_token=null,updated_at=now() where id=o.id returning * into o;
  elsif p_data->>'status' in ('processing','requires_action') then
   update public.booking_payment_orders set state=p_data->>'status',updated_at=now() where id=o.id and state not in ('cancelled','paid') returning * into o;
  end if;
 elsif p_action='cancel_unattached' then
  if o.intent_id is null and o.attempt::text=p_data->>'attempt' and o.state='creating' then
   update public.bookings set estimate=jsonb_set(estimate,'{calendarReservation}',(estimate->'calendarReservation')||'{"state":"released"}'::jsonb)
    where id=b.id and status='New' and estimate->'calendarReservation'->>'attempt'=o.attempt::text;
   update public.booking_payment_orders set state='cancelled',confirmation_token=null,updated_at=now() where id=o.id returning * into o;
  end if;
 else raise exception 'Unsupported payment action.';
 end if;
 return to_jsonb(o);
end;
$$;

-- Remove only derived slots belonging to unpaid drafts. Leave customer records,
-- payment sessions, and confirmed appointments untouched.
delete from public.booking_calendar_slots s using public.bookings b
  where s.booking_id=b.id and b.status='New';

create function public.iman_booking_paid_calendar_version() returns integer
language sql stable security definer set search_path = public, pg_temp as $$ select 1; $$;
revoke all on function public.iman_booking_paid_calendar_version() from public,anon,authenticated;
grant execute on function public.iman_booking_paid_calendar_version() to service_role;
revoke all on function public.iman_payment_order(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.iman_payment_order(text,uuid,jsonb) to service_role;

do $$
begin
  if exists(select 1 from iman_paid_calendar_before prior where
    prior.n <> (select count(*) from public.bookings) or
    prior.fingerprint is distinct from (select md5(string_agg(md5(to_jsonb(b)::text), '' order by id)) from public.bookings b)) then
    raise exception 'Paid calendar migration changed customer booking data';
  end if;
end;
$$;
notify pgrst, 'reload schema';
commit;
