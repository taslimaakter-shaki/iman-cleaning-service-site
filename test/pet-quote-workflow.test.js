const assert = require('node:assert/strict');
const { harness } = require('./standard-condition-checkout.test');
const { fixture } = require('./crm-quote-editor.test');
const { validateAndPrice } = require('../api/booking/_saved-quote');
const { pricingRows } = require('../api/booking/_payment-receipt-pdf');
const { savedQuote } = require('../api/crm/_quotes');

function requestFor(count, shedding = count) {
  return {
    pricingMode: 'deep_formula', serviceKey: 'deep', serviceZip: '11421',
    eligibility: {
      serviceZip: '11421', requestedService: 'deep', propertyStatus: 'occupied',
      serviceIntent: 'cleaning', cleaningCategory: 'residential', propertyType: 'apartment',
      unitCount: '1', waterDamage: 'no', excessiveBelongings: 'no', utilitiesAvailable: 'yes',
      unsafeConditions: 'no', clutter: 'low', buildup: 'none', hazards: 'none', roomConditionVersion: 6,
      propertyHasPets: 'yes', propertyPetCount: count, propertySheddingPetCount: shedding, propertyPetType: 'dogs', petsSecured: 'yes'
    },
    unitDetails: [{
      bedrooms: 2, fullBathrooms: 1, halfBathrooms: 0, kitchens: 1, livingRooms: 1, diningRooms: 0,
      additionalRooms: 0, refrigerator: 'no', oven: 'yes', cabinets: 'no', windowCleaning: 'no',
      roomConditions: {
        'bedrooms:1': { clutter: 'low', dust: 'heavy' },
        'bedrooms:2': { clutter: 'low', dust: 'none' },
        'fullBathrooms:1': { clutter: 'low', dust: 'none', buildup: 'none', mold: 'some' },
        'kitchens:1': { clutter: 'low', dust: 'none', grease: 'heavy' },
        'livingRooms:1': { clutter: 'low', dust: 'none' }
      }
    }],
    customer: { firstName: 'Test', lastName: 'Customer', email: 'test@example.test' }
  };
}

async function checkoutQuote(h, request, pkg) {
  const terms = h.checkout._test;
  const schedule = h.state.slots[0].value;
  const result = await h.checkout(h.request({
    ...request, schedule, arrivalPreference: 'morning', inspectionAvailable: 'yes',
    customer: { ...request.customer, address: '123 Example St', city: 'Queens', state: 'NY', zip: request.serviceZip, phone: '+12125550123' },
    agreements: { laborHours: true, completion: true, condition: true, terms: true },
    inspectionAcknowledgment: { answer: 'yes', version: terms.AGREEMENT_VERSION,
      policyVersion: require('../api/booking/_inspection-policy').WALKTHROUGH_POLICY_VERSION,
      acknowledgedAt: new Date(Date.now() - 15000).toISOString() },
    agreementReview: { accepted: true, signedName: 'Test Customer',
      version: terms.AGREEMENT_VERSION, acceptanceText: terms.AGREEMENT_ACCEPTANCE_TEXT,
      openedAt: new Date(Date.now() - 10000).toISOString(), scrolledToEndAt: new Date(Date.now() - 5000).toISOString(),
      acceptedAt: new Date().toISOString(), contextFingerprint: JSON.stringify({
        packageId: pkg.id, total: pkg.price, laborHours: pkg.manHours, schedule }) }
  }), {});
  assert.equal(result.status, 201, result.error);
  assert.equal(h.state.sessions.at(-1).get('metadata[total_amount_cents]'), String(pkg.priceCents));
  assert.deepEqual(h.state.bookings.at(-1).estimate.propertyPets, pkg.propertyPets);
}

async function run() {
  // $623.32 before tax includes the oven, heavy dust, grease and mold.
  for (const [count, shedding, amount] of [[1, '0', 0], [1, '1', 3117], [2, 2, 6233], [3, 3, 9350], [4, 1, 3117], [20, 20, 9350]]) {
    const request = requestFor(count, shedding);
    if (Number(shedding) !== count) {
      Object.assign(request.eligibility, { propertyPetType: 'other', propertyOtherPetType: 'Fish or rabbits' });
    } else {
      delete request.eligibility.propertySheddingPetCount;
    }
    const h = harness();
    const available = await h.availability(h.request(request), {});
    assert.equal(available.status, 200, available.error);
    const pkg = available.package;
    assert.equal(pkg.petPricingVersion, 3);
    assert.equal(pkg.subtotalCents, 62332 + amount);
    assert.equal(pkg.protectedPetSubtotalCents, amount);
    assert.equal(pkg.protectedPetFeeCents, amount + Math.round(amount * .08875));
    assert.equal(pkg.priceCents, pkg.subtotalCents + pkg.taxCents);
    assert.equal(validateAndPrice(request).pkg.priceCents, pkg.priceCents);
    assert.equal(validateAndPrice(request, pkg).pkg.priceCents, pkg.priceCents);
    const rows = pricingRows({ estimate: pkg }, {});
    assert.deepEqual(rows.filter(([label]) => /pet/i.test(label)), amount ? [['Pet cleaning', '$' + (amount / 100).toFixed(2)]] : []);
    assert.equal(rows.reduce((sum, [, value]) => sum + Math.round(Number(value.slice(1)) * 100), 0), pkg.subtotalCents);
    assert.doesNotMatch(JSON.stringify(pkg.propertyPets), /percent|rate|%/i);
    await checkoutQuote(h, request, pkg);
  }

  const old = requestFor(1);
  delete old.eligibility.propertySheddingPetCount;
  const stored = validateAndPrice(old, { petPricingVersion: 2 }).pkg;
  assert.equal(stored.protectedPetSubtotalCents, 6233);
  assert.equal(validateAndPrice({ ...old, packageSnapshot: stored }).pkg.protectedPetSubtotalCents, 3117);
  const saved = fixture();
  saved.add('saved_quote', 'SAVED-1', { ...old, quoteId: 'SAVED-1', version: 1, createdAt: Date.now(),
    expiresAt: Date.now() + 86400000, packageSnapshot: stored });
  const oldCheckout = harness(saved.api);
  const reopened = { ...old, savedQuoteToken: 'VALID' };
  const oldAvailability = await oldCheckout.availability(oldCheckout.request(reopened), {});
  assert.equal(oldAvailability.package.priceCents, stored.priceCents);
  await checkoutQuote(oldCheckout, reopened, stored);

  const request = requestFor(3);
  const current = validateAndPrice(request).pkg;
  for (const [prior, grossFee] of [[{}, 90], [{ protectedPetFeeCents: 5000 }, 50], [current, 101.80]]) {
    const snapshot = validateAndPrice(request, prior).pkg;
    if (!prior.protectedPetFeeCents) delete snapshot.protectedPetFeeCents;
    assert.equal(snapshot.propertyPets.fee, grossFee);
    const record = { ...request, quoteId: 'SAVED-1', version: 1, createdAt: Date.now(),
      expiresAt: Date.now() + 86400000, packageSnapshot: snapshot };
    assert.equal(validateAndPrice(record).pkg.priceCents, current.priceCents, 'Public input cannot select a historical fee');
    assert.equal(savedQuote(record, {}).amountCents, snapshot.priceCents);
    const f = fixture();
    f.add('saved_quote', 'SAVED-1', record);
    const checkout = await f.api.applySavedDiscount('VALID', current, '');
    assert.equal(checkout.priceCents, snapshot.priceCents);
    await f.api.saveDiscount({ source: 'saved', id: 'SAVED-1', discountCents: 1000,
      version: (await f.api.load('saved', 'SAVED-1')).version, discountLabel: 'Loyalty' });
    const revision = (await f.api.load('saved', 'SAVED-1')).state.revision;
    const edited = await f.api.applySavedDiscount('VALID', current, revision);
    assert.equal(edited.priceCents, snapshot.priceCents - 1000);
    assert.equal(edited.propertyPets.fee, grossFee);
  }
  console.log('Pet pricing matches availability, saved quotes, CRM discounts, checkout and invoice rows.');
}
run().catch(error => { console.error(error); process.exitCode = 1; });
