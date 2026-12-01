const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const shared = require('../api/booking/_shared');
const arrival = require('../api/booking/_arrival-preference');

for (const serviceKey of ['standard', 'deep', 'move', 'post', 'hourly', 'recurring']) {
  const pkg = { ...shared.calculateHourlyCleaningQuote(4), serviceKey };
  assert.throws(() => arrival.assertNewBookingArrivalPreferenceEligible(pkg, 'any_day'), {
    statusCode: 400, code: 'ARRIVAL_PREFERENCE_INVALID'
  });
  for (const key of ['exact', 'morning', 'afternoon']) {
    assert.equal(arrival.assertNewBookingArrivalPreferenceEligible(pkg, key).flexible, false);
  }
  // Existing appointments still need their agreed windows and prices.
  const legacy = arrival.applyArrivalDiscount(pkg, 'any_day');
  assert.equal(legacy.arrivalPreference.flexible, true);
  assert.equal(legacy.arrivalPreference.percent, serviceKey === 'recurring' ? 0 : 5);
  assert.equal(arrival.arrivalWindowLabel('any_day', 2), '8:00 AM–5:30 PM');
}

const slots = Object.freeze([
  Object.freeze({ date: '2030-12-02', time: '08:00', value: '2030-12-02T08:00:00-05:00', flexibleEligible: true, anytimeEligible: true, arrivalOptions: ['morning'] }),
  Object.freeze({ date: '2030-12-02', time: '17:30', value: '2030-12-02T17:30:00-05:00', flexibleEligible: true, anytimeEligible: true, arrivalOptions: ['afternoon'] })
]);
const pkg = shared.calculateHourlyCleaningQuote(4);
const filename = require.resolve('../api/booking/_availability');
const localRequire = createRequire(filename);
const mod = { exports: {} };
vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
  module: mod, process: { env: {} }, require: name => name === './_shared' ? {
    ...shared, availableSlotsForPackage: async () => slots, residentialAvailability: async () => slots,
    calculateResidentialQuoteBundle: () => pkg, getPackageBundle: () => pkg,
    readJsonBody: async req => req.body, json: (_, status, body) => ({ status, body })
  } : localRequire(name)
});

(async () => {
  for (const request of [
    { method: 'POST', body: { serviceZip: '11432', serviceKey: 'hourly', pricingMode: 'hourly_formula', unitDetails: [{ hours: 4 }] } },
    { method: 'POST', body: { serviceZip: '11432', serviceKey: 'deep', pricingMode: 'deep_formula', unitDetails: [{}] } },
    { method: 'GET', query: { packageId: pkg.id } }
  ]) {
    const result = await mod.exports(request, {});
    assert.equal(result.status, 200, result.body.error);
    assert.deepEqual(result.body.slots, slots.map(slot => ({ ...slot, anytimeEligible: false })));
    assert.equal(result.body.package.price, pkg.price);
  }
  assert(slots.every(slot => slot.anytimeEligible), 'Public availability must not mutate shared legacy scheduling data');
  assert.doesNotMatch(fs.readFileSync('crm.js', 'utf8'), /<option value="any_day">/);
  console.log('New bookings reject Anytime, expose fixed choices without changing prices, and preserve legacy arrival agreements.');
})().catch(error => { console.error(error); process.exitCode = 1; });
