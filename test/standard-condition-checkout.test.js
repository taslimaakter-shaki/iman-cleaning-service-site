const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
process.env.STRIPE_SECRET_KEY = 'sk_test_mock';
const shared = require('../api/booking/_shared');
const model = require('../booking-conditions');
const clone = value => JSON.parse(JSON.stringify(value));

// Use the real quote, availability, eligibility, agreement and checkout code.
// All persistence, calendar and Stripe boundaries stay in memory.
function harness(quoteAdmin) {
  const state = { bookings: [], sessions: [], slotPackages: [], slots: [
    { value: '2030-09-17T12:00:00Z', date: '2030-09-17', time: '08:00',
      label: 'Tuesday, September 17 at 8:00 AM', arrivalOptions: ['morning'], flexibleEligible: true }
  ] };
  const env = { STRIPE_SECRET_KEY: 'sk_test_mock' };
  const mockShared = { ...shared,
    readJsonBody: async req => req.body,
    json: (_, status, value) => ({ status, ...value }),
    residentialAvailability: async pkg => { state.slotPackages.push(clone(pkg)); return state.slots; },
    availableSlotsForPackage: async pkg => { state.slotPackages.push(clone(pkg)); return state.slots; },
    createBooking: async booking => {
      if (state.bookingError) throw state.bookingError;
      state.bookings.push(clone(booking));
    },
    deletePendingBooking: async () => {}, makeUniqueOrderNumber: async () => 'TEST-ONLY',
    listAllBookings: async () => state.history || []
  };
  const deps = { './_shared': mockShared,
    '../crm/_quote-admin': quoteAdmin || { checkSavedCheckout: async () => '' },
    '../account/_shared': { authenticatedUser: async () => null },
    './_calendar': { assertCalendarReady: async () => {}, newReservation: () => ({ attempt: 'test' }),
      attachCheckout: async () => {}, cleanupCheckout: async () => {} },
    './_deposit-payment': { prepare: async (id, params) => {
      assert.equal(id, state.bookings.at(-1).id);
      state.deferred = new URLSearchParams(params);
      return { url: '/booking-payment.html#test-only' };
    } }
  };
  function load(file) {
    const absolute = path.join(__dirname, '..', file), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(absolute, 'utf8'), {
      module, exports: module.exports, require: name => deps[name] || require('node:module').createRequire(absolute)(name),
      process: { env }, Buffer, URL, URLSearchParams, Date, Intl, console,
      fetch: async (url, options) => {
        assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions', 'No real provider request');
        state.sessions.push(new URLSearchParams(options.body));
        return { ok: true, text: async () => JSON.stringify({ id: 'cs_mock', url: 'https://checkout.stripe.test/test-only' }) };
      }
    }, { filename: absolute });
    return module.exports;
  }
  const availability = load('api/booking/_availability.js');
  const checkout = load('api/booking/_checkout.js');
  const request = body => ({ method: 'POST', headers: { host: 'www.imancleaningservice.com' }, body });
  return { state, env, checkout, availability, request };
}

async function run() {
  const h = harness(), { state, request } = h;
  const unit = { bedrooms: 1, fullBathrooms: 1, halfBathrooms: 0, kitchens: 1,
    livingRooms: 0, diningRooms: 0, additionalRooms: 0, refrigerator: 'empty', oven: 'yes', cabinets: 'no' };
  unit.roomConditions = Object.fromEntries(model.roomsForUnit(unit).map(room => [room.id,
    Object.fromEntries(Object.keys(model.definitions).filter(kind => model.applicable(room, kind, 4))
      .map(kind => [kind, kind === 'clutter' ? 'low' : 'none']))]));
  unit.roomConditions['bedrooms:1'].dust = 'heavy';
  unit.roomConditions['fullBathrooms:1'].buildup = 'some';
  unit.roomConditions['fullBathrooms:1'].mold = 'some';
  unit.roomConditions['kitchens:1'].grease = 'heavy';
  const body = { pricingMode: 'standard_formula', serviceKey: 'standard', serviceZip: '11432', inspectionAvailable: 'yes',
    eligibility: { requestedService: 'standard', propertyStatus: 'occupied', cleaningCategory: 'residential',
      serviceIntent: 'cleaning', serviceZip: '11432', propertyType: 'apartment', unitCount: '1',
      waterDamage: 'no', excessiveBelongings: 'no', utilitiesAvailable: 'yes', unsafeConditions: 'no',
      clutter: 'low', buildup: 'none', hazards: 'none', roomConditionVersion: 4 },
    unitDetails: [unit], promoCode: '', schedule: state.slots[0].value, arrivalPreference: 'morning',
    customer: { firstName: 'Test', lastName: 'Customer', email: 'test@example.test', phone: '+12125550123',
      address: '123 Example St', city: 'Queens', state: 'NY', zip: '11432' },
    agreements: { laborHours: true, completion: true, condition: true, terms: true }
  };
  assert.equal((await h.availability(request(body), {})).status, 410);
  assert.equal((await h.checkout(request(body), {})).status, 410);
  assert.equal(state.sessions.length, 0);
  Object.assign(body, { pricingMode: 'recurring_formula', serviceKey: 'recurring',
    recurringOrderNumber: '12345678', recurringPlan: 'weekly' });
  body.eligibility.requestedService = 'recurring';
  state.history = [{ id: 'previous', status: 'Completed', schedule: '2030-09-10T12:00:00Z',
    email: body.customer.email, phone: body.customer.phone, service: 'standard',
    estimate: { orderNumber: '12345678', payment: { status: 'paid', paidCents: 10000 } } }];
  const terms = h.checkout._test;
  for (const version of [5, 4, 3, 2]) {
    body.eligibility.roomConditionVersion = version;
    const available = await h.availability(request(body), {});
    assert.equal(available.status, 200, available.error);
    const pkg = require('../api/booking/_recurring-discount').applyRecurringDiscount(
      available.package, { plan: 'weekly', code: 'WEEKLY20', percent: 20 });
    body.inspectionAcknowledgment = { answer: 'yes', version: terms.AGREEMENT_VERSION, policyVersion: require('../api/booking/_inspection-policy').WALKTHROUGH_POLICY_VERSION,
      acknowledgedAt: new Date(Date.now() - 15000).toISOString() };
    body.agreementReview = { accepted: true, signedName: 'Test Customer',
      version: terms.AGREEMENT_VERSION, acceptanceText: terms.AGREEMENT_ACCEPTANCE_TEXT,
      openedAt: new Date(Date.now() - 10000).toISOString(), scrolledToEndAt: new Date(Date.now() - 5000).toISOString(),
      acceptedAt: new Date().toISOString(), contextFingerprint: JSON.stringify({
        packageId: pkg.id, total: pkg.price, laborHours: pkg.manHours, schedule: body.schedule }) };
    const result = await h.checkout(request(body), {});
    assert.equal(result.status, 201, result.error);
    assert.equal(result.checkoutUrl, 'https://checkout.stripe.test/test-only');
    const stripe = state.sessions.at(-1), booking = state.bookings.at(-1), cents = Math.round(pkg.price * 100);
    assert.equal(cents, version === 5 ? 34442 : 30958);
    assert.equal(stripe.get('metadata[total_amount_cents]'), String(cents));
    assert.equal(stripe.get('line_items[0][price_data][unit_amount]'), String(Math.round(cents * 0.25)));
    assert.equal(stripe.get('metadata[remaining_amount_cents]'), String(cents - Math.round(cents * 0.25)));
    assert.equal(booking.estimate.agreementAcceptance.context.totalCents, cents);
    assert.equal(booking.estimate.payment.totalCents, cents);
    assert.equal(booking.estimate.manHours, pkg.manHours);
    assert.equal(state.slotPackages.at(-1).manHours, pkg.manHours);
    assert.equal(booking.estimate.eligibility.roomConditionVersion, version);
    assert.deepEqual(booking.estimate.units[0].roomConditions, unit.roomConditions);
    for (const kind of ['dust', 'buildup', 'mold', 'clutter']) {
      assert.equal(booking.estimate[`${kind}Adjustment`].amountCents, pkg[`${kind}Adjustment`].amountCents);
    }
    assert.equal(stripe.get('customer_email'), body.customer.email);
    h.env.BOOKING_PAYMENT_FLOW = 'server';
    const deferred = await h.checkout(request(body), {});
    assert.equal(deferred.status, 201, deferred.error);
    assert.equal(h.state.deferred.get('metadata[total_amount_cents]'), String(cents));
    delete h.env.BOOKING_PAYMENT_FLOW;
  }
  const before = [state.bookings.length, state.sessions.length];
  const invalidZip = clone(body); invalidZip.serviceZip = invalidZip.eligibility.serviceZip = '90210';
  assert.equal((await h.availability(request(invalidZip), {})).status, 400);
  assert.equal((await h.checkout(request(invalidZip), {})).status, 400);
  const missingCondition = clone(body); delete missingCondition.unitDetails[0].roomConditions['kitchens:1'].grease;
  assert.equal((await h.availability(request(missingCondition), {})).status, 400);
  assert.equal((await h.checkout(request(missingCondition), {})).status, 400);
  const staleAmount = clone(body); staleAmount.eligibility.roomConditionVersion = 5;
  const staleResult = await h.checkout(request(staleAmount), {});
  assert.equal(staleResult.status, 400, 'Repriced quotes require a matching agreement');
  assert.match(staleResult.error, /agreement/i);
  state.bookingError = Object.assign(new Error('Schedule conflict while saving'), { statusCode: 409, code: '23P01' });
  const raced = await h.checkout(request(body), {});
  assert.equal(raced.status, 409);
  assert.equal(raced.code, 'APPOINTMENT_CONFLICT');
  state.bookingError = null;
  state.slots = [];
  const unavailable = await h.checkout(request(body), {});
  assert.equal(unavailable.status, 409, 'Unavailable appointment cannot proceed');
  assert.equal(unavailable.code, 'APPOINTMENT_CONFLICT');
  assert.deepEqual([state.bookings.length, state.sessions.length], before, 'Invalid requests never create bookings or Stripe sessions');
  console.log('Recurring quote → availability → signed agreement → Stripe: v5, v4 and legacy amounts, saved details, deposit/balance, both payment flows and validation passed. External providers mocked.');
}
module.exports = { harness };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
