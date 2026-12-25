const crypto = require('crypto');
const shared = require('../booking/_shared');
const store = require('../booking/_additional-store');
const model = require('../booking/_added-services-model');
const fail = (message, statusCode = 409) => Object.assign(new Error(message), { statusCode });
const SERVICES = new Set(['standard', 'deep', 'move', 'post', 'hourly']);
const PRIORITIES = new Set(['Kitchen', 'Bathrooms', 'Bedrooms', 'Living areas', 'Floors', 'Dusting']);
const transition = (bookingId, id, operation, payload) => store.rpc('iman_added_service_transition', {
  p_booking_id: bookingId, p_id: id, p_operation: operation, p_payload: payload
});
const patch = (booking, order, values) => transition(booking.id, order.id, 'patch', { expectedStatuses: [order.status], patch: values });
const getOrder = (booking, id) => booking.estimate?.addedServices?.find(o => o.id === id);
function assertCanAdd(booking) {
  if (!booking) throw fail('Booking not found.', 404);
  if (!['Confirmed', 'Cleaner assigned'].includes(booking.status) || Date.parse(booking.schedule) <= Date.now()) throw fail('Add services to a confirmed upcoming appointment.');
  if (booking.estimate?.secondVisitSchedule) throw fail('A two-visit booking needs a staff scheduling review before adding services.');
  const payment = booking.estimate?.payment || {};
  if (payment.provider === 'external' || !payment.stripeCustomerId || !payment.paymentMethodId) throw fail('This booking needs a saved card before an added service can be authorized.');
  if (payment.remaining?.status === 'captured' || model.active(booking).some(o => o.status !== 'authorized')) throw fail('Resolve the existing payment operation before adding another service.');
  if (booking.estimate?.rescheduling?.cancellationOperation || ['pending','processing','declining'].includes(booking.estimate?.rescheduling?.request?.status)) throw fail('Resolve the appointment change first.');
}
function price(booking, draft = {}) {
  const serviceKey = shared.cleanText(draft.serviceKey, 30);
  if (!SERVICES.has(serviceKey)) throw fail('Choose an available cleaning service.', 400);
  const saved = booking.estimate?.eligibility || {};
  const input = draft.eligibility || {};
  const propertyType = saved.propertyType || booking.estimate?.propertyType || input.propertyType;
  if (serviceKey !== 'hourly' && !['house','apartment','condo','coop','co-op'].includes(propertyType)) throw fail('Choose the property type in Home details.', 400);
  const unitDetails = draft.unitDetails;
  if (!Array.isArray(unitDetails) || !unitDetails.length || unitDetails.length > 10) throw fail('Select the rooms or work-hours for the added service.', 400);
  // ZIP, eligibility and identity come from the booking. Only service scope can
  // change here; browser totals, customer fields and saved-quote tokens are ignored.
  const eligibility = { ...saved, requestedService: serviceKey, propertyType,
    serviceZip: saved.serviceZip || booking.address?.match(/\b\d{5}\b/)?.[0] || '',
    propertyStatus: serviceKey === 'move' ? 'moving' : serviceKey === 'post' ? 'renovated' : 'occupied',
    unitCount: unitDetails.length, houseFloorSelection: input.houseFloorSelection || saved.houseFloorSelection || [],
    roomConditionVersion: require('../../booking-conditions').VERSION,
    ...(serviceKey === 'move' ? { movingKitchenPricingVersion: require('../../booking-moving-kitchens').VERSION } : {}) };
  for (const key of ['propertyHasPets','propertyPetCount','propertySheddingPetCount','propertyPetType','propertyOtherPetType','petsSecured','previousPetBuildup']) eligibility[key] = input[key] ?? saved[key];
  const basePackage = serviceKey === 'hourly' ? shared.calculateHourlyCleaningQuote(unitDetails[0].hours)
    : shared.calculateResidentialQuoteBundle(unitDetails, serviceKey, eligibility);
  // This is work added to an existing booking. Apply the established returning
  // customer offer once, on the server, without repricing the original service.
  const { applyPromotion, PROMOTIONS } = require('../booking/_promo');
  const pkg = applyPromotion(basePackage, PROMOTIONS.RETURNING5);
  const amountCents = Math.round(pkg.price * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !Number.isFinite(pkg.manHours) || pkg.manHours <= 0) throw fail('The added service could not be priced.', 400);
  const priorities = [...new Set((Array.isArray(draft.priorities) ? draft.priorities : []).filter(p => PRIORITIES.has(p)))];
  return { serviceKey, eligibility, unitDetails, pkg, priorities, notes: shared.cleanText(draft.notes, 2500) };
}
function reviewKey(booking, quote, id, expires) {
  const secret = process.env.BOOKING_MANAGEMENT_SECRET || process.env.ADMIN_TOKEN;
  if (!secret) throw fail('CRM quote review is not configured.', 503);
  return crypto.createHmac('sha256', secret).update(JSON.stringify([booking.id, booking.schedule, booking.status, booking.estimate, quote, id, expires])).digest('hex');
}
const duration = (booking, quote) => quote.pkg.manHours / Math.max(1, Number(booking.estimate?.cleanerCount) || 2);
async function prepare(booking, draft) {
  assertCanAdd(booking);
  const quote = price(booking, draft);
  await shared.assertScheduleAvailable(booking.schedule, shared.bookingDurationHours(booking) + duration(booking, quote), booking.id);
  const id = crypto.randomUUID(), expires = Date.now() + 20 * 60 * 1000;
  return { id, expires, reviewKey: reviewKey(booking, quote, id, expires), package: quote.pkg,
    pricingRows: require('../booking/_payment-receipt-pdf').pricingRows(model.serviceBooking(booking, { quote }), {}),
    amountCents: Math.round(quote.pkg.price * 100), totals: model.totals(booking),
    card: cardLabel(booking), durationHours: duration(booking, quote) };
}
function cardLabel(booking) {
  const p = booking.estimate?.payment || {};
  return p.cardLast4 ? `${p.cardBrand || 'Card'} ending in ${p.cardLast4}` : 'Saved payment method';
}
async function stripe(path, { method = 'GET', params = {}, key } = {}) {
  const secret = process.env.STRIPE_SECRET_KEY || process.env.Stripe_Secret_Key;
  if (!/^sk_/.test(secret || '')) throw fail('Stripe is not configured.', 503);
  const response = await fetch(`https://api.stripe.com/v1/${path}`, { method,
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded', ...(key ? { 'Idempotency-Key': key } : {}) },
    ...(method === 'POST' ? { body: new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== '').map(([k,v]) => [k,String(v)])) } : {}), signal: AbortSignal.timeout(20000) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(fail(data.error?.message || 'Payment could not be verified.', response.status), { intent: data.error?.payment_intent, definite:response.status >= 400 && response.status < 500 && ![409,429].includes(response.status) });
  return data;
}
function verifyIntent(booking, order, intent) {
  if (!intent?.id || intent.metadata?.added_service_id !== order.id || intent.metadata?.parent_booking_id !== booking.id || intent.amount !== order.amountCents || intent.currency !== 'usd' || intent.capture_method !== 'manual') throw fail('The payment does not match this added service. Contact support.', 503);
  const customer = typeof intent.customer === 'string' ? intent.customer : intent.customer?.id;
  if (customer !== order.stripeCustomerId) throw fail('The saved customer does not match the payment.', 503);
  return intent;
}
async function authorize(booking, order, { call = stripe, save = patch } = {}) {
  if (['authorized','captured'].includes(order.status)) return order;
  if (order.status !== 'authorizing') throw fail('Remove this unsuccessful addition and review a new quote.');
  if (!order.paymentIntentId && Date.now() - Date.parse(order.createdAt) > 23 * 3600000) throw fail('The authorization result needs a payment-provider review before retrying.');
  let intent;
  try {
    intent = order.paymentIntentId ? await call(`payment_intents/${encodeURIComponent(order.paymentIntentId)}?expand[]=latest_charge`)
      : await call('payment_intents', { method: 'POST', key: `added-service-${order.id}`, params: {
        amount: order.amountCents, currency: 'usd', customer: order.stripeCustomerId, payment_method: order.paymentMethodId,
        confirm: 'true', off_session: 'true', capture_method: 'manual', 'payment_method_types[0]': 'card',
        'expand[0]': 'latest_charge', description: `Added ${order.quote.pkg.serviceLabel} for booking ${booking.id}`,
        'metadata[parent_booking_id]': booking.id, 'metadata[payment_type]': 'added_service_authorization', 'metadata[added_service_id]': order.id
      } });
  } catch (error) {
    // A timeout/5xx may still have created a hold. Keep the same operation and
    // idempotency key; never create a second payment to resolve an uncertain one.
    if (error.intent) intent = typeof error.intent === 'string' ? await call(`payment_intents/${encodeURIComponent(error.intent)}?expand[]=latest_charge`) : error.intent;
    else if (error.definite && !(order.kind === 'visit_revision' && error.statusCode !== 402)) return save(booking, order, {status:'authorization_failed',lastError:'The payment provider rejected the authorization. Remove this attempt and check the saved payment method.'});
    else { await save(booking, order, { lastError: 'Authorization could not be confirmed. Retry this same operation; no new charge will be created.' }); throw error; }
  }
  verifyIntent(booking, order, intent);
  if (order.kind === 'visit_revision' && (
    !['requires_capture','requires_payment_method','requires_action','canceled'].includes(intent.status) ||
    (intent.status === 'requires_capture' && (intent.payment_method !== order.paymentMethodId ||
      intent.amount_capturable !== order.amountCents)))) throw fail('Verify the visit authorization before continuing.', 503);
  if (intent.status !== 'requires_capture' || intent.amount_capturable !== order.amountCents) {
    return save(booking, order, { status: 'authorization_failed', paymentIntentId: intent.id,
      lastError: 'The bank did not authorize the hold. No service was confirmed. Remove this attempt and arrange a valid saved payment method.' });
  }
  const card = intent.latest_charge?.payment_method_details?.card || {};
  return save(booking, order, { status: 'authorized', paymentIntentId: intent.id, confirmedAt: new Date().toISOString(),
    captureBefore: card.capture_before ? new Date(card.capture_before * 1000).toISOString() : '',
    cardBrand: card.brand || '', cardLast4: card.last4 || '', lastError: '' });
}
async function confirm(booking, body) {
  let order = getOrder(booking, body.id);
  if (order?.kind === 'visit_revision') throw fail('Check this authorization from the visit quote.');
  if (!order) {
    assertCanAdd(booking);
    if (body.confirm !== true || !/^[a-f0-9-]{36}$/i.test(body.id || '') || !Number.isFinite(body.expires) || body.expires < Date.now()) throw fail('Review the quote again before confirming.');
    const quote = price(booking, body.draft);
    const expected = reviewKey(booking, quote, body.id, body.expires);
    if (typeof body.reviewKey !== 'string' || body.reviewKey.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(body.reviewKey))) throw fail('The booking or quote changed. Review it again.');
    await shared.assertScheduleAvailable(booking.schedule, shared.bookingDurationHours(booking) + duration(booking, quote), booking.id);
    order = await transition(booking.id, body.id, 'begin', { expectedEstimate: booking.estimate, expectedSchedule: booking.schedule,
      order: { id: body.id, status: 'authorizing', quote, amountCents: Math.round(quote.pkg.price * 100),
        workHours: quote.pkg.manHours, durationHours: duration(booking, quote), stripeCustomerId:booking.estimate.payment.stripeCustomerId,
        paymentMethodId:booking.estimate.payment.paymentMethodId, createdAt: new Date().toISOString(), notices: {} } });
  }
  order = await authorize(booking, order);
  if (order.status === 'authorized') {
    const fresh = await shared.getBooking(booking.id);
    await require('../booking/_added-service-notifications').notify(fresh, order);
    await shared.updateBookingGoogleCalendar(fresh, 'reschedule', { notifyCustomer: false }).catch(() => null);
  }
  return order;
}
async function remove(booking, order) {
  if (order.kind === 'visit_revision' && order.status === 'authorizing') throw fail('Resolve the visit authorization before canceling.');
  if (['canceled','refunded'].includes(order.status)) return order;
  if (order.status === 'authorization_failed' && !order.paymentIntentId) return patch(booking,order,{status:'canceled',canceledAt:new Date().toISOString()});
  if (!order.paymentIntentId) order = await authorize(booking, order);
  if (!order.paymentIntentId) throw fail('Resolve the authorization before removing this service.');
  const intent = verifyIntent(booking, order, await stripe(`payment_intents/${encodeURIComponent(order.paymentIntentId)}`));
  order = await patch(booking, order, { status: 'canceling' });
  if (intent.status === 'succeeded') {
    const refund = await stripe('refunds', { method: 'POST', key: `added-service-refund-${order.id}`, params: { payment_intent: intent.id, amount: order.amountCents } });
    if (!['pending','succeeded'].includes(refund.status)) throw fail('The added-service refund needs attention.');
    return patch(booking, order, { status: 'refunded', refundId: refund.id, refundStatus: refund.status, refundedAt: new Date().toISOString() });
  }
  const canceled = intent.status === 'canceled' ? intent : await stripe(`payment_intents/${encodeURIComponent(intent.id)}/cancel`, { method: 'POST', key: `added-service-cancel-${order.id}` });
  if (canceled.status !== 'canceled') throw fail('The hold could not be released.');
  return patch(booking, order, { status: 'canceled', canceledAt: new Date().toISOString() });
}
async function captureAll(booking) {
  for (let order of model.active(booking)) {
    if (order.status === 'captured') continue;
    if (!['authorized','capturing'].includes(order.status)) throw fail('Resolve or remove the pending added service before completing this booking.');
    order = await patch(booking, order, { status: 'capturing' });
    let intent = verifyIntent(booking, order, await stripe(`payment_intents/${encodeURIComponent(order.paymentIntentId)}`));
    if (intent.status === 'canceled') {
      await patch(booking, order, { status: 'authorization_failed', lastError: 'The hold expired. Remove this addition and authorize it again before completing.' });
      throw fail('An added-service hold expired. Re-authorize it before completing.');
    }
    if (intent.status !== 'succeeded') intent = await stripe(`payment_intents/${encodeURIComponent(intent.id)}/capture`, { method: 'POST', key: `added-service-capture-${order.id}`, params: { amount_to_capture: order.amountCents } });
    verifyIntent(booking, order, intent);
    if (intent.status !== 'succeeded' || intent.amount_received !== order.amountCents) throw fail('The added-service payment was not fully collected. Retry completion after checking its status.');
    await patch(booking, order, { status: 'captured', capturedAt: new Date().toISOString(), lastError: '' });
  }
}
async function cancelAll(booking) { for (const order of model.active(booking)) await remove(await shared.getBooking(booking.id), order); }
async function handle(booking, body) {
  if (body.operation === 'context') { assertCanAdd(booking); return { eligibility: booking.estimate?.eligibility || {}, propertyType: booking.estimate?.propertyType || '', customerName: booking.client_name, orderNumber: booking.estimate?.orderNumber || booking.id }; }
  if (body.operation === 'preview') return prepare(booking, body.draft);
  if (body.operation === 'confirm') return { order: await confirm(booking, body) };
  const order = getOrder(booking, body.id);
  if (!order) throw fail('Added service not found.', 404);
  if (order.kind === 'visit_revision' && body.operation === 'retry' && order.status === 'authorizing') {
    return require('./_visit-quote').resume(booking, order);
  }
  if (body.operation === 'retry') return { order: await confirm(booking, body) };
  if (body.operation === 'remove') {
    if (['captured','capturing'].includes(order.status)) throw fail('Use the booking cancellation workflow to refund collected payments.');
    const removed = await remove(booking, order);
    await shared.updateBookingGoogleCalendar(await shared.getBooking(booking.id), 'reschedule', {notifyCustomer:false}).catch(() => null);
    return { order: removed };
  }
  throw fail('Unknown added-service action.', 400);
}
module.exports = { authorize, handle, price, prepare, confirm, captureAll, cancelAll, assertCanAdd, verifyIntent, reviewKey };
