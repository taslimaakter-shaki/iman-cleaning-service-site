const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const conditions = require('../booking-conditions');
const { recommendResidentialService } = require('../api/booking/_shared');

const source = fs.readFileSync('book-now.js', 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const { routes, update, ctx, run, answers } = require('./service-list-fixture')('move');
assert.equal(update({ movingDirection: 'move-in' }).count, 2);
assert.equal(update({ emptyByService: 'no' }).property, false);
assert.match(update({}).error, /empty/);
run('finishServiceList()');
assert.deepEqual(routes, ['questions']);
for (const direction of ['move-in', 'move-out']) {
  const ready = update({ movingDirection: direction, emptyByService: 'yes' });
  assert.equal(ready.property, false);
  assert.equal(ready.canContinue, true);
  const eligibility = answers();
  assert.equal(eligibility.propertyStatus, 'moving');
  assert.equal(eligibility.movingDirection, direction);
  assert.equal(recommendResidentialService(eligibility).serviceKey, 'move');
  for (const invalid of [{ movingDirection: '' }, { movingDirection: 'other' },
    { emptyByService: undefined }, { emptyByService: 'no' }]) {
    assert.equal(recommendResidentialService({ ...eligibility, ...invalid }).type, 'ineligible');
  }
}
assert.equal(update({ propertyType: 'apartment' }).canContinue, true);
assert.equal(update({ emptyByService: 'no' }).canContinue, false);
run('finishServiceList()');
assert.deepEqual(routes, ['questions']);
update({ emptyByService: 'yes' });
run('finishServiceList()');
assert.deepEqual(routes, ['questions', 'home']);
assert.equal(ctx.propertyTypeForm.hidden, false);
assert.equal(ctx.unitCountForm.hidden, true);
assert.equal(ctx.homeList.hidden, false);
assert.equal(answers().unitCount, '1');
ctx.crmQuoteMode = true;
run('continueWithService("move")');
assert.equal(routes.at(-1), 'units');
update({ propertyType: '' });
run('continueWithService("move")');
assert.equal(routes.at(-1), 'questions');
const browser = { window: { ImanBookingConditions: conditions } };
const normalize = vm.runInNewContext(
  section('  const restoreBookingDraft =', '    suspendDraftSaving = true;') + 'return draft; }; restoreBookingDraft',
  { serviceArea: { normalize: zip => zip }, canUseInstantQuoteZip: () => true, window: browser.window }
);
const draft = {
  fields: { zip: '11421', requestedService: 'move', schedule: 'old' },
  view: { conditionMode: true }, state: { package: {}, highestStageReached: 6, unitDetails: [{ bedrooms: 2 }] }
};
const recovered = normalize(draft);
assert.equal(recovered.view.serviceChoiceMode, true);
assert.equal(recovered.fields.schedule, '');
assert.equal(recovered.state.package, undefined);
assert.equal(recovered.state.unitDetails[0].bedrooms, 2);
Object.assign(draft.fields, { movingDirection: 'move-out', emptyByService: 'yes' });
assert.equal(normalize(draft), draft);
console.log('Moving Cleaning direct link, eligibility, edits, CRM and draft recovery passed.');
