const assert = require('node:assert/strict');
const model = require('../booking-conditions');
const { calculateResidentialQuoteBundle: quote } = require('../api/booking/_shared');
const eligibility = { roomConditionVersion: 4, requestedService: 'standard', hazards: 'none',
  clutter: 'low', buildup: 'none', constructionFinished: 'yes', contractorItemsRemoved: 'yes' };
function unit(overrides = {}, service = 'standard') {
  const value = { bedrooms: 1, fullBathrooms: 1, halfBathrooms: 1, kitchens: 1,
    livingRooms: 2, diningRooms: 1, livingDining: 'combined', additionalRooms: 1,
    additionalRoomTypes: { office: 1 }, refrigerator: 'no', oven: 'no', cabinets: 'no',
    constructionAreas: {}, ...overrides };
  value.roomConditions = Object.fromEntries(model.roomsForUnit(value).map(room => [room.id,
    Object.fromEntries(Object.keys(model.definitions).filter(kind => model.applicable(room, kind, 4, service))
      .map(kind => [kind, kind === 'clutter' ? 'low' : 'none']))]));
  return value;
}
const adjustment = { dust: 'dustAdjustment', buildup: 'buildupAdjustment', grease: 'buildupAdjustment', mold: 'moldAdjustment' };
const base = unit();
assert.equal(model.VERSION, 8);
assert.ok([1, 2, 3, 4, 5, 6, 7, 8].every(model.supportedVersion));
assert.deepEqual(model.choicesFor('dust').map(level => level.value), ['none', 'heavy']);
assert.equal(model.levelFor('dust', 'some').rate, 0, 'Saved Moderate answers remain valid and free');
assert.deepEqual(model.choicesFor('buildup').map(level => level.value), ['none', 'some', 'heavy']);
// Every applicable room and level keeps the Standard base and uses the exact
// extra amount Deep Cleaning would charge. Unaffected rooms stay uncharged.
for (const room of model.roomsForUnit(base)) {
  for (const kind of Object.keys(adjustment).filter(kind => model.applicable(room, kind, 4))) {
    for (const level of model.definitions[kind].levels) {
      const selected = structuredClone(base);
      selected.roomConditions[room.id][kind] = level.value;
      const standard = quote([selected], 'standard', eligibility);
      const deep = quote([selected], 'deep', { ...eligibility, requestedService: 'deep' });
      const field = adjustment[kind];
      const rateBase = room.key === 'halfBathrooms' ? 60 : room.key === 'combinedLivingDining' ? 100 : 80;
      assert.equal(standard[field].amountCents, Math.round(rateBase * model.levelFor(kind, level.value, 4).rate), `${room.label}/${kind}/${level.value}`);
      assert.equal(standard[field].amountCents, deep[field].amountCents);
      assert.equal(standard.basePrice, 360);
      assert.equal(standard.priceCents, 36000 + standard[field].totalCents);
    }
  }
}
const bath = unit({ bedrooms: 0, halfBathrooms: 0, kitchens: 0, livingRooms: 0, diningRooms: 0,
  livingDining: 'none', additionalRooms: 0, additionalRoomTypes: {}, constructionAreas: {} });
bath.roomConditions['fullBathrooms:1'].buildup = 'some';
assert.equal(quote([bath], 'standard', eligibility).priceCents, 9355);
bath.roomConditions['fullBathrooms:1'].mold = 'some';
assert.equal(quote([bath], 'standard', eligibility).priceCents, 14581, 'Independent extras never compound');
bath.roomConditions['fullBathrooms:1'].clutter = 'heavy';
assert.equal(quote([bath], 'standard', eligibility).clutterAdjustment.amountCents, 3000, 'Clutter keeps the Standard room rate');

const kitchen = unit({ bedrooms: 0, fullBathrooms: 0, halfBathrooms: 0, kitchens: 2, livingRooms: 0,
  diningRooms: 0, livingDining: 'none', additionalRooms: 0, additionalRoomTypes: {},
  refrigerator: 'empty', oven: 'yes', cabinets: 'yes', cabinetCount: 10, drawerCount: 4, cabinetsEmpty: 'yes' });
kitchen.roomConditions['kitchens:1'].grease = 'some';
kitchen.roomConditions['kitchens:2'].grease = 'heavy';
const grease = quote([kitchen], 'standard', eligibility);
assert.deepEqual(grease.buildupAdjustment.affectedAreas.map(a => [a.roomId, a.baseAreaPrice, a.amountCents]),
  [['kitchens:1', 123, 6150], ['kitchens:2', 123, 7380]]);
assert.equal(grease.buildupAdjustment.amountCents, quote([{ ...kitchen, refrigerator: 'not-empty' }], 'standard', eligibility).buildupAdjustment.amountCents);
assert.equal(grease.buildupAdjustment.amountCents, quote([{ ...kitchen, refrigerator: 'no' }], 'standard', eligibility).buildupAdjustment.amountCents);
assert.equal(grease.buildupAdjustment.amountCents, quote([kitchen], 'deep', eligibility).buildupAdjustment.amountCents);

const mixed = unit();
mixed.roomConditions['bedrooms:1'].dust = 'heavy';
mixed.roomConditions['fullBathrooms:1'] = { clutter: 'moderate', buildup: 'heavy', mold: 'heavy' };
mixed.roomConditions['halfBathrooms:1'] = { clutter: 'low', buildup: 'some', mold: 'some' };
mixed.roomConditions['combinedLivingDining:1'].dust = 'heavy';
mixed.roomConditions['livingRooms:2'].dust = 'heavy';
mixed.roomConditions['additionalRooms:1'].dust = 'heavy';
mixed.roomConditions['kitchens:1'].grease = 'heavy';
const multi = quote([mixed, kitchen], 'standard', eligibility);
assert.equal(multi.dustAdjustment.amountCents, 13600);
assert.equal(multi.moldAdjustment.amountCents, 11600);
assert.equal(multi.buildupAdjustment.amountCents, 12600 + 13530);
assert.equal(multi.clutterAdjustment.amountCents, 2000);
assert.equal(multi.priceCents, multi.subtotalCents + multi.taxCents);
assert.equal(multi.units.reduce((sum, u) => sum + u.subtotalCents, 0), multi.priceCents);
assert.equal(multi.manHours, Math.ceil(multi.price / 80 * 2) / 2);
for (const field of [...new Set(Object.values(adjustment)), 'clutterAdjustment']) {
  assert.equal(multi[field].amountCents, multi[field].affectedAreas.reduce((sum, a) => sum + a.amountCents, 0));
}
// Saved version-2, version-3 and unversioned room answers preserve old charges.
const legacy = quote([mixed], 'standard', { ...eligibility, roomConditionVersion: 3 });
for (const version of [2, undefined]) {
  const old = quote([mixed], 'standard', { ...eligibility, roomConditionVersion: version });
  assert.equal(old.priceCents, legacy.priceCents);
  assert.equal(old.manHours, legacy.manHours);
}
assert.equal(legacy.dustAdjustment.amountCents, 9200);
assert.equal(legacy.moldAdjustment.amountCents, 6800);
assert.equal(legacy.buildupAdjustment.amountCents, 7500);
// No change to Deep, Moving, Post-Construction or Recurring pricing.
for (const service of ['deep', 'move', 'post', 'recurring']) {
  const selected = unit(service === 'post' ? { constructionAreas: { bedrooms: 1 } } : {}, service);
  for (const answers of Object.values(selected.roomConditions)) {
    for (const kind of Object.keys(answers)) answers[kind] = kind === 'clutter' ? 'several' : 'heavy';
  }
  const old = quote([selected], service, { ...eligibility, roomConditionVersion: 3 });
  const current = quote([selected], service, eligibility);
  assert.equal(current.priceCents, old.priceCents, service);
  assert.equal(current.manHours, old.manHours, service);
}
console.log('Standard version-4 pricing: all room/condition levels, kitchen extras, refrigerator exclusion, taxes, hours, multiple units and old-quote compatibility passed.');
