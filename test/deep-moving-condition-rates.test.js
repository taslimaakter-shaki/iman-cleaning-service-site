const assert = require('node:assert/strict');
const model = require('../booking-conditions');
const { calculateResidentialQuoteBundle: quote } = require('../api/booking/_shared');
const { validateAndPrice } = require('../api/booking/_saved-quote');
const { POLICY_VERSION } = require('../api/booking/_inspection-policy');
const { harness } = require('./standard-condition-checkout.test');

function sample(serviceKey, direction, version = model.VERSION) {
  const moving = serviceKey === 'move';
  const eligibility = {
    roomConditionVersion: version, requestedService: serviceKey, propertyStatus: moving ? 'moving' : 'occupied',
    serviceIntent: 'cleaning', cleaningCategory: 'residential', serviceZip: '11432', propertyType: 'apartment',
    unitCount: '1', waterDamage: 'no', excessiveBelongings: 'no', utilitiesAvailable: 'yes',
    unsafeConditions: 'no', clutter: 'low', buildup: 'none', hazards: 'none', propertyHasPets: 'no',
    ...(moving ? { movingKitchenPricingVersion: 1, movingDirection: direction, emptyByService: 'yes', previousPetBuildup: 'no' } : {})
  };
  const unit = {
    bedrooms: 1, fullBathrooms: 1, halfBathrooms: 1, kitchens: 1, livingRooms: 1, diningRooms: 1,
    livingDining: 'combined', additionalRooms: 0, refrigerator: 'no', oven: 'no', cabinets: 'no',
    ...(moving ? { movingKitchens: [{ excludeKitchenItems: 'yes', excludeOven: 'yes', excludeRefrigerator: 'yes', excludeCabinets: 'yes' }] } : {})
  };
  unit.roomConditions = Object.fromEntries(model.roomsForUnit(unit).map(room => [room.id,
    Object.fromEntries(Object.keys(model.definitions).filter(kind => model.applicable(room, kind, version, serviceKey))
      .map(kind => [kind, kind === 'clutter' ? 'low' : 'none']))]));
  return { eligibility, unitDetails: [unit], serviceKey, pricingMode: serviceKey + '_formula', serviceZip: '11432' };
}

const rates = {
  clutter: { low: 0, moderate: 50, several: 100, heavy: 200 },
  dust: { none: 0, heavy: 80 },
  buildup: { none: 0, some: 80, heavy: 100 },
  mold: { none: 0, some: 80, heavy: 200 },
  grease: { none: 0, some: 100, heavy: 150 }
};
const roomPrices = { bedrooms: 80, fullBathrooms: 80, halfBathrooms: 60, kitchens: 100, combinedLivingDining: 100 };
function checkLevels(service, direction) {
  const { eligibility, unitDetails: [unit] } = sample(service, direction);
  for (const room of model.roomsForUnit(unit)) {
    assert.equal('clutter' in unit.roomConditions[room.id], service === 'deep');
    for (const kind of Object.keys(unit.roomConditions[room.id])) {
      for (const [answer, rate] of Object.entries(rates[kind])) {
        const changed = structuredClone(unit);
        changed.roomConditions[room.id][kind] = answer;
        const pkg = quote([changed], service, eligibility);
        const fee = pkg[(kind === 'grease' ? 'buildup' : kind) + 'Adjustment'];
        const cents = roomPrices[room.key] * rate;
        assert.equal(fee.amountCents, cents, [direction || service, room.id, kind, answer].join('/'));
        assert.equal(pkg.priceCents, 42000 + cents + Math.round(cents * 0.08875));
      }
    }
  }
  // Oven and cabinet interiors increase the grease base. The fridge only increases the dust base.
  if (service === 'move') unit.movingKitchens = [{ excludeKitchenItems: 'no', cabinetCount: 12, drawerCount: 6 }];
  else Object.assign(unit, { oven: 'yes', refrigerator: 'empty', cabinets: 'yes', cabinetsEmpty: 'yes', cabinetCount: 12, drawerCount: 6 });
  Object.assign(unit.roomConditions['kitchens:1'], { grease: 'heavy', dust: 'heavy' });
  const kitchen = quote([unit], service, eligibility);
  assert.equal(kitchen.dustAdjustment.amountCents, 18800); // 80% of $235
  assert.equal(kitchen.buildupAdjustment.amountCents, 29250); // 150% of $195
  assert.equal(kitchen.manHourRate, 80);
  assert.equal(kitchen.manHours, Math.ceil(kitchen.priceCents / 8000 * 2) / 2);
}

async function checkCheckout(service, direction, version, kitchenCount = 1) {
  const h = harness(), terms = h.checkout._test;
  const body = sample(service, direction, version);
  const unit = body.unitDetails[0], rooms = unit.roomConditions;
  unit.kitchens = kitchenCount;
  if (kitchenCount === 2) {
    rooms['kitchens:2'] = { ...rooms['kitchens:1'] };
    if (service === 'move') unit.movingKitchens.push({ ...unit.movingKitchens[0], basePrice: 1 });
  }
  rooms['bedrooms:1'].dust = 'heavy';
  if (service === 'deep') rooms['bedrooms:1'].clutter = 'heavy';
  Object.assign(rooms['fullBathrooms:1'], { mold: 'heavy', buildup: 'heavy' });
  rooms['halfBathrooms:1'].mold = 'some';
  rooms['kitchens:1'].grease = 'some';
  // Significant mold in the full bath and moderate mold in the half bath.
  const moldCents = version === 6 ? 8000 + 3600 : 16000 + 4800;
  const kitchenCents = version >= 8 ? 10000 : 8000;
  const fees = version === 6 ? [3200, moldCents, 11200, service === 'deep' ? 4800 : 0]
    : [6400, moldCents, 8000 + kitchenCents, service === 'deep' ? 16000 : 0];
  const cents = fees.reduce((sum, fee) => sum + fee + Math.round(fee * 0.08875), 32000 + kitchenCount * kitchenCents);
  Object.assign(body, {
    schedule: h.state.slots[0].value, arrivalPreference: 'morning', promoCode: '',
    customer: { firstName: 'Test', lastName: 'Customer', email: 'test@example.test', phone: '+12125550123',
      address: '123 Example St', city: 'Queens', state: 'NY', zip: '11432' },
    agreements: { laborHours: true, completion: true, condition: true, terms: true }
  });
  assert.equal(validateAndPrice(body).pkg.priceCents, cents);
  const available = await h.availability(h.request(body), {});
  assert.equal(available.status, 200, available.error);
  const pkg = available.package;
  assert.equal(pkg.units[0].baseItems.find(item => item.key === 'kitchen').amount, kitchenCount * kitchenCents / 100);
  if (service === 'move') {
    for (const kitchen of pkg.units[0].movingKitchens) {
      assert.equal(kitchen.basePrice, kitchenCents / 100);
      assert.equal(kitchen.total, kitchen.basePrice);
    }
  }
  assert.equal(pkg.moldAdjustment.amountCents, moldCents);
  assert.equal(pkg.priceCents, cents);
  body.inspectionAcknowledgment = { version: terms.AGREEMENT_VERSION, policyVersion: POLICY_VERSION,
    acknowledgedAt: new Date(Date.now() - 15000).toISOString() };
  body.agreementReview = { accepted: true, signedName: 'Test Customer',
    version: terms.AGREEMENT_VERSION, acceptanceText: terms.AGREEMENT_ACCEPTANCE_TEXT,
    openedAt: new Date(Date.now() - 10000).toISOString(), scrolledToEndAt: new Date(Date.now() - 5000).toISOString(),
    acceptedAt: new Date().toISOString(), contextFingerprint: JSON.stringify({
      packageId: pkg.id, total: pkg.price, laborHours: pkg.manHours, schedule: body.schedule }) };
  const result = await h.checkout(h.request(body), {});
  assert.equal(result.status, 201, result.error);
  const stripe = h.state.sessions[0];
  assert.equal(stripe.get('metadata[total_amount_cents]'), String(cents));
  assert.equal(stripe.get('line_items[0][price_data][unit_amount]'), String(Math.round(cents / 4)));
  assert.equal(h.state.bookings[0].estimate.payment.totalCents, cents);
  assert.equal(h.state.bookings[0].estimate.eligibility.roomConditionVersion, version);
}

async function run() {
  for (const service of ['recurring', 'post', 'standard']) {
    for (const [kind, levels] of Object.entries(rates)) {
      for (const answer of Object.keys(levels)) {
        assert.equal(model.levelFor(kind, answer, model.VERSION, service).rate, model.levelFor(kind, answer, 6, service).rate);
      }
    }
  }
  for (const [service, direction] of [['deep'], ['move', 'move-in'], ['move', 'move-out']]) {
    checkLevels(service, direction);
    for (const version of [6, 7, model.VERSION]) await checkCheckout(service, direction, version);
    await checkCheckout(service, direction, model.VERSION, 2);
  }
  console.log('Deep, Move-In and Move-Out condition rates, existing quotes and checkout totals passed.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
