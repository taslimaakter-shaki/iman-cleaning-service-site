const assert = require('node:assert/strict');
const {calculateResidentialQuoteBundle} = require('../api/booking/_shared');
const {applyRecurringDiscount, discountForDays} = require('../api/booking/_recurring-discount');
const {VERSION} = require('../booking-conditions');
const unit = {bedrooms:1,fullBathrooms:1,halfBathrooms:0,kitchens:1,hasLivingRoom:'yes',hasDiningRoom:'no',livingDining:'living_only',hasPets:'no',refrigerator:'no',oven:'no',cabinets:'no',additionalCleaning:'no',windowCleaning:'no',additionalRooms:0};
const eligibility = {buildup:'none',clutter:'low',hazards:'none'};
const quote = changes => calculateResidentialQuoteBundle([{...unit,...changes}], 'recurring', eligibility);
const base = quote({});
const empty = quote({refrigerator:'empty',oven:'yes',cabinets:'yes',cabinetCount:2,drawerCount:1,cabinetsEmpty:'yes'});
const full = quote({refrigerator:'not-empty',oven:'yes',cabinets:'yes',cabinetCount:2,drawerCount:1,cabinetsEmpty:'no'});
assert.ok(empty.priceCents > base.priceCents);
assert.ok(full.priceCents > empty.priceCents);
assert.equal(empty.units[0].bedrooms,base.units[0].bedrooms);
assert.equal(empty.units[0].fullBathrooms,base.units[0].fullBathrooms);
assert.equal(empty.units[0].refrigerator,'empty');
assert.equal(full.units[0].cabinetsEmpty,'no');
assert.ok(full.teamHours >= base.teamHours);
const discounted = applyRecurringDiscount(full,{plan:'weekly',code:'WEEKLY20',percent:20});
assert.equal(discounted.priceCents, full.priceCents - Math.round(full.priceCents * 0.2));
assert.throws(()=>quote({cabinets:'yes',cabinetCount:0,drawerCount:0,cabinetsEmpty:'yes'}));
assert.equal(quote({}).priceCents,base.priceCents);

function kitchens(count, version, answers = {}, extras = {}) {
  const roomConditions = Object.fromEntries(Array.from({length:count}, (_, index) =>
    ['kitchens:' + (index + 1), {clutter:'low', dust:'none', grease:'none', ...answers}]));
  return calculateResidentialQuoteBundle([{bedrooms:0, fullBathrooms:0, halfBathrooms:0, kitchens:count,
    livingRooms:0, diningRooms:0, additionalRooms:0, refrigerator:'no', oven:'no', cabinets:'no', roomConditions, ...extras}],
    'recurring', {...eligibility, roomConditionVersion:version});
}
const current = kitchens(1, VERSION);
assert.equal(current.priceCents, 8000);
assert.equal(kitchens(2, VERSION).priceCents, 16000);
assert.equal(kitchens(1, 7).priceCents, 5000);
assert.equal(kitchens(1, VERSION, {}, {oven:'yes'}).priceCents, 13000);
for (const [days, expected] of [[7, 6400], [14, 6800], [28, 7200]]) {
  assert.equal(applyRecurringDiscount(current, discountForDays(days)).priceCents, expected);
}
const conditions = kitchens(1, VERSION, {dust:'heavy', grease:'some', clutter:'moderate'});
assert.equal(conditions.dustAdjustment.amountCents, 3200);
assert.equal(conditions.buildupAdjustment.amountCents, 6400);
assert.equal(conditions.clutterAdjustment.amountCents, 3200);
console.log('Recurring extras: empty/not-empty pricing, counts, duration, discount and preserved home details passed.');
