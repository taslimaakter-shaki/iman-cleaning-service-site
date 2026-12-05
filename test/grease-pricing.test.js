const assert = require('node:assert/strict');
const model = require('../booking-conditions');
const { calculateResidentialQuoteBundle: quote } = require('../api/booking/_shared');

function kitchen(service, level, extra = {}) {
  const unit = { bedrooms: 0, fullBathrooms: 0, halfBathrooms: 0, kitchens: 1,
    livingRooms: 0, diningRooms: 0, livingDining: 'none', additionalRooms: 0,
    refrigerator: 'no', oven: 'no', cabinets: 'no', constructionAreas: { kitchens: 1 }, ...extra };
  unit.roomConditions = Object.fromEntries(model.roomsForUnit(unit).map(room => [room.id,
    Object.fromEntries(Object.keys(model.definitions).filter(kind => model.applicable(room, kind, 5, service))
      .map(kind => [kind, kind === 'clutter' ? 'low' : kind === 'grease' ? level : 'none']))]));
  return unit;
}
const eligibility = { roomConditionVersion: 5, hazards: 'none', clutter: 'low', buildup: 'none',
  constructionFinished: 'yes', contractorItemsRemoved: 'yes' };

assert.deepEqual(model.choicesFor('grease').map(level => [level.value, level.rate]),
  [['none', 0], ['some', 80], ['heavy', 100]]);
for (const [service, basis] of [['standard', 80], ['deep', 80], ['post', 100], ['recurring', 50]]) {
  for (const [level, rate, oldRate] of [['none', 0, 0], ['some', 80, 50], ['heavy', 100, 60]]) {
    const unit = kitchen(service, level);
    const current = quote([unit], service, eligibility);
    const old = quote([unit], service, { ...eligibility, roomConditionVersion: 4 });
    assert.equal(current.buildupAdjustment.amountCents, basis * rate, `${service}/${level}`);
    assert.equal(old.buildupAdjustment.amountCents, basis * oldRate, `${service}/${level} saved v4`);
    assert.equal(current.basePrice, old.basePrice);
    assert.equal(current.priceCents - old.priceCents,
      current.buildupAdjustment.totalCents - old.buildupAdjustment.totalCents);
    for (const key of ['clutterAdjustment', 'dustAdjustment', 'moldAdjustment'])
      assert.deepEqual(current[key].affectedAreas, old[key].affectedAreas);
  }
}
const mixed = quote([kitchen('standard', 'some'), kitchen('standard', 'heavy')], 'standard', eligibility);
assert.deepEqual(mixed.buildupAdjustment.affectedAreas.map(a => [a.unitNumber, a.percentage, a.amountCents]),
  [[1, 80, 6400], [2, 100, 8000]]);
const extras = kitchen('standard', 'heavy', { refrigerator: 'empty', oven: 'yes', cabinets: 'yes',
  cabinetCount: 10, drawerCount: 4, cabinetsEmpty: 'yes' });
assert.equal(quote([extras], 'standard', eligibility).buildupAdjustment.amountCents, 16600);
assert.equal(quote([{ ...extras, refrigerator: 'no' }], 'standard', eligibility).buildupAdjustment.amountCents, 16600,
  'Refrigerator cleaning remains excluded from the grease basis');

const move = kitchen('move', 'some', { kitchens: 2, movingKitchens: [
  { excludeKitchenItems: 'no', cabinetCount: 12, drawerCount: 6 },
  { excludeKitchenItems: 'yes', excludeOven: 'yes', excludeRefrigerator: 'yes', excludeCabinets: 'yes' }
] });
move.roomConditions['kitchens:2'].grease = 'heavy';
const moveEligibility = { ...eligibility, movingKitchenPricingVersion: 1 };
const moved = quote([move], 'move', moveEligibility);
assert.deepEqual(moved.buildupAdjustment.affectedAreas.map(a => [a.baseAreaPrice, a.percentage, a.amountCents]),
  [[175, 80, 14000], [80, 100, 8000]]);
assert.equal(moved.clutterAdjustment.amountCents, 0);
assert.equal(quote([move], 'move', { ...moveEligibility, roomConditionVersion: 4 }).buildupAdjustment.amountCents, 13550);
move.movingKitchens[0] = { ...move.movingKitchens[0], excludeKitchenItems: 'yes', excludeOven: 'no',
  excludeRefrigerator: 'yes', excludeCabinets: 'no' };
assert.equal(quote([move], 'move', moveEligibility).buildupAdjustment.amountCents, moved.buildupAdjustment.amountCents);
console.log('Grease pricing: 80% Moderate and 100% Heavy, unchanged service bases, per-unit/per-kitchen extras, refrigerator exclusion, taxes and saved v4 prices passed.');
