const crypto = require('node:crypto');
const store = require('../booking/_additional-store');
const model = require('../booking/_partial-refunds');
const receipt = require('../booking/_partial-refund-receipt');
const fail = (message, statusCode = 409) => Object.assign(new Error(message), {statusCode, safeRefundMessage:true});
const idOf = value => typeof value === 'string' ? value : value?.id;
const validId = id => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id || '');
const transition = (bookingId, id, operation, payload = {}) => store.rpc('iman_partial_refund_transition', {
  p_booking_id:bookingId, p_id:id, p_operation:operation, p_payload:payload
});

async function stripe(path, params, key) {
  const secret = process.env.STRIPE_SECRET_KEY || process.env.Stripe_Secret_Key;
  if (!secret?.startsWith('sk_')) throw fail('Stripe is not configured for refunds.', 503);
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method:params ? 'POST' : 'GET', headers:{Authorization:`Bearer ${secret}`,
      'Content-Type':'application/x-www-form-urlencoded', ...(key ? {'Idempotency-Key':key} : {})},
    ...(params ? {body:new URLSearchParams(params).toString()} : {}), signal:AbortSignal.timeout(18000)
  });
  const data = await response.json();
  if (!response.ok) throw fail('Stripe could not verify this refund. Check its status before trying again.', 503);
  return data;
}

function input(body) {
  const raw = String(body.amount ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) throw fail('Enter a refund amount with up to two decimal places.', 400);
  const amountCents = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amountCents > 99999999) throw fail('Enter a valid refund amount greater than zero.', 400);
  const reason = String(body.reason ?? '').trim();
  if (!reason || reason.length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(reason)) throw fail('Enter a reason of up to 500 characters.', 400);
  return {amountCents, reason};
}

async function refundsFor(chargeId) {
  const result = [];
  let after = '';
  for (let page = 0; page < 100; page++) {
    const list = await stripe(`refunds?charge=${encodeURIComponent(chargeId)}&limit=100${after ? `&starting_after=${encodeURIComponent(after)}` : ''}`);
    if (!Array.isArray(list.data)) throw fail('Stripe returned an incomplete refund history.');
    result.push(...list.data);
    if (!list.has_more) return result;
    const next = list.data.at(-1)?.id;
    if (!next || next === after) break;
    after = next;
  }
  throw fail('Review this payment in Stripe before issuing another refund.');
}

async function sources(booking) {
  const p = booking.estimate.payment;
  const additional = await store.request(`${store.ORDERS}?booking_id=eq.${encodeURIComponent(booking.id)}&select=id,status,amount_cents,payment_intent_id,paid_at&order=created_at.desc`);
  if (additional.some(o => !['paid','canceled'].includes(o.status))) throw fail('Resolve the additional-work payment before issuing a refund.');
  const candidates = [
    ...additional.filter(o => o.status === 'paid').map(o => ({paymentIntentId:o.payment_intent_id, label:'Additional work', source:'additional_work', expectedCents:o.amount_cents})),
    ...(booking.estimate.addedServices || []).filter(o => o.status === 'captured').reverse().map(o => ({paymentIntentId:o.paymentIntentId, label:`Added ${o.quote?.pkg?.serviceLabel || 'service'}`, source:'added_service', expectedCents:o.amountCents})),
    ...[...(p.capturedBalanceHistory || []), ...(p.remaining?.status === 'captured' ? [p.remaining] : [])].reverse().map(b => ({paymentIntentId:b.paymentIntentId, label:'Original service balance', source:'original', expectedCents:b.amountCents})),
    {paymentIntentId:p.depositPaymentIntentId || p.paymentIntentId, label:p.paymentType === 'deposit_25' ? 'Original service deposit' : 'Original service payment', source:'original', expectedCents:p.paymentType === 'deposit_25' ? p.depositCents : p.paidCents}
  ];
  const seen = new Set(), verified = [];
  for (const source of candidates) {
    if (!/^pi_[a-zA-Z0-9_]+$/.test(source.paymentIntentId || '')) throw fail('A collected payment could not be located. Review it in Stripe.');
    if (seen.has(source.paymentIntentId)) continue;
    seen.add(source.paymentIntentId);
    const intent = await stripe(`payment_intents/${encodeURIComponent(source.paymentIntentId)}?expand[]=latest_charge`);
    const charge = intent.latest_charge;
    if (intent.id !== source.paymentIntentId || intent.currency !== 'usd' || intent.status !== 'succeeded'
      || !Number.isSafeInteger(intent.amount_received) || intent.amount_received <= 0
      || (p.stripeCustomerId && idOf(intent.customer) !== p.stripeCustomerId)
      || !charge?.id || idOf(charge.payment_intent) !== intent.id || !charge.paid || !charge.captured || charge.disputed
      || intent.amount_received !== Number(source.expectedCents)) throw fail('A payment is not fully collected or needs review in Stripe. No refund was issued.');
    const history = await refundsFor(charge.id);
    if (history.some(r => !['succeeded','failed','canceled'].includes(r.status))) throw fail('A refund is still pending in Stripe. Wait for it to finish before starting another.');
    const refundedCents = history.filter(r => model.reserved(r.status)).reduce((sum,r) => sum + r.amount, 0);
    if (!Number.isSafeInteger(refundedCents) || refundedCents < 0 || refundedCents > intent.amount_received || refundedCents !== charge.amount_refunded) throw fail('Stripe payment totals changed. Refresh and review the refund again.');
    const card = charge.payment_method_details?.card;
    verified.push({...source, chargeId:charge.id, capturedCents:intent.amount_received, refundedCents,
      availableCents:intent.amount_received-refundedCents,
      card:card?.last4 ? `${card.brand || 'Card'} ending in ${card.last4}` : 'Original payment method'});
  }
  return verified;
}

function allocate(payments, amountCents) {
  let left = amountCents;
  const allocations = [];
  for (const p of payments) {
    const amount = Math.min(left, p.availableCents);
    if (amount) allocations.push({paymentIntentId:p.paymentIntentId, chargeId:p.chargeId, source:p.source, label:p.label, card:p.card, amountCents:amount, status:'unsubmitted'});
    left -= amount;
    if (!left) break;
  }
  if (left) throw fail('The refund amount exceeds the remaining refundable payment.', 400);
  return allocations;
}

function signature(value) {
  const secret = process.env.BOOKING_MANAGEMENT_SECRET || process.env.ADMIN_TOKEN;
  if (!secret) throw fail('Secure refund review is not configured.', 503);
  // JSON objects returned from Postgres can have a different key order.
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k,canonical(v[k])])) : v;
  return crypto.createHmac('sha256',secret).update(JSON.stringify(canonical(value))).digest('hex');
}

async function prepare(booking, body, reviewId = crypto.randomUUID(), expires = Date.now()+600000) {
  model.assertCanStart(booking);
  const {amountCents, reason} = input(body), payments = await sources(booking);
  const availableCents = payments.reduce((sum,p)=>sum+p.availableCents,0);
  const allocations = allocate(payments,amountCents);
  const review = {id:reviewId, expires, bookingId:booking.id, amountCents, reason, availableCents,
    remainingRefundableCents:availableCents-amountCents, allocations, receiptContext:receipt.context(booking,payments)};
  review.reviewKey = signature({review, estimate:booking.estimate, payments});
  return review;
}

function verifyRefund(refund, bookingId, operation, allocation) {
  if (!refund?.id || refund.amount !== allocation.amountCents || refund.currency !== 'usd'
    || idOf(refund.charge) !== allocation.chargeId || idOf(refund.payment_intent) !== allocation.paymentIntentId
    || refund.metadata?.iman_refund_id !== operation.id || refund.metadata?.booking_id !== bookingId
    || !['succeeded','pending','requires_action','failed','canceled'].includes(refund.status)) throw fail('The refund response needs review in Stripe. Check its status before trying again.');
  return {refundId:refund.id, status:refund.status};
}

async function processOperation(booking, operation) {
  for (const part of operation.allocations) {
    if (['succeeded','failed','canceled'].includes(part.status)) continue;
    try {
      let refund;
      if (part.refundId) refund = await stripe(`refunds/${encodeURIComponent(part.refundId)}`);
      else {
        const history = await refundsFor(part.chargeId);
        const matches = history.filter(r => r.metadata?.iman_refund_id === operation.id);
        if (matches.length > 1) throw fail('More than one matching refund was found. Review this payment in Stripe.');
        refund = matches[0];
        if (!refund) {
          // Never risk reusing a pruned Stripe idempotency key after an uncertain result.
          if (Date.now()-Date.parse(operation.createdAt) > 23*3600000) throw fail('This refund needs manual verification in Stripe before another attempt.');
          refund = await stripe('refunds', {charge:part.chargeId, amount:String(part.amountCents),
            'metadata[booking_id]':booking.id, 'metadata[iman_refund_id]':operation.id,
            'metadata[staff_reason]':operation.reason}, `crm-partial-refund-${operation.id}-${part.chargeId}`);
        }
      }
      const result = verifyRefund(refund,booking.id,operation,part);
      operation = await transition(booking.id,operation.id,'record',{chargeId:part.chargeId,...result});
    } catch (error) {
      operation = await transition(booking.id,operation.id,'error',{message:error.safeRefundMessage ? error.message : 'Refund verification is incomplete. Use Check refund status; do not start a separate refund.'});
      return {operation, needsAttention:true};
    }
  }
  if (['succeeded','partially_succeeded'].includes(operation.status)) {
    try {operation=await receipt.notify(booking.id,operation.id);}
    catch {return {operation,receiptNeedsAttention:true};}
  }
  return {operation};
}

async function handleRefundEvent(event) {
  const incoming=event.data?.object;
  if (!['refund.created','refund.updated','refund.failed'].includes(event.type) || !validId(incoming?.metadata?.iman_refund_id)) return {processed:false};
  const booking=await require('../booking/_shared').getBooking(incoming.metadata.booking_id);
  const operation=model.entries(booking).find(o=>o.id===incoming.metadata.iman_refund_id);
  if (!operation) return {processed:false};
  const refund=await stripe(`refunds/${encodeURIComponent(incoming.id)}`);
  const part=operation.allocations.find(p=>p.chargeId===idOf(refund.charge));
  if (!part) throw fail('Refund does not match this booking.');
  await transition(booking.id,operation.id,'record',{chargeId:part.chargeId,verifiedCurrent:true,...verifyRefund(refund,booking.id,operation,part)});
  const latest=await require('../booking/_shared').getBooking(booking.id);
  const result=await processOperation(latest,model.entries(latest).find(o=>o.id===operation.id));
  if (result.needsAttention || result.receiptNeedsAttention) throw fail('Refund follow-up needs another attempt.',503);
  return {processed:true};
}

async function handle(booking, body) {
  if (body.operation === 'context') {
    const history = model.entries(booking);
    if (model.summary(booking).inProgress) return {history, availableCents:0, inProgress:true};
    model.assertCanStart(booking);
    const payments = await sources(booking);
    return {history, payments, availableCents:payments.reduce((sum,p)=>sum+p.availableCents,0)};
  }
  if (body.operation === 'preview') return prepare(booking,body);
  if (body.operation === 'check') {
    const operation = model.entries(booking).find(o=>o.id===body.id);
    if (!operation) throw fail('Refund not found.',404);
    return processOperation(booking,operation);
  }
  if (body.operation !== 'confirm' || body.confirm !== true || !validId(body.id)) throw fail('Review and confirm the refund first.',400);
  const values = input(body), existing = model.entries(booking).find(o=>o.id===body.id);
  if (existing) {
    if (existing.amountCents !== values.amountCents || existing.reason !== values.reason) throw fail('This refund was already submitted with different details.');
    return processOperation(booking,existing);
  }
  if (!Number.isSafeInteger(body.expires) || body.expires < Date.now() || body.expires > Date.now()+600000) throw fail('This review expired. Review the refund again.');
  const review = await prepare(booking,body,body.id,body.expires);
  if (typeof body.reviewKey !== 'string' || !/^[a-f0-9]{64}$/.test(body.reviewKey)
    || !crypto.timingSafeEqual(Buffer.from(body.reviewKey),Buffer.from(review.reviewKey))) throw fail('The payment or refund details changed. Review the refund again.');
  const operation = await transition(booking.id,review.id,'begin',{expectedEstimate:booking.estimate,
    order:{id:review.id,amountCents:review.amountCents,reason:review.reason,allocations:review.allocations,receiptContext:review.receiptContext}});
  return processOperation(booking,operation);
}
module.exports = {handle, prepare, input, allocate, sources, processOperation, verifyRefund, handleRefundEvent};
