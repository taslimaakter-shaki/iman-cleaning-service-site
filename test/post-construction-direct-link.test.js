const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { recommendResidentialService } = require('../api/booking/_shared');

const source = fs.readFileSync('book-now.js', 'utf8');
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const { routes, update, answers, run, ctx } = require('./service-list-fixture')('post');
for (const invalid of ['', 'no', 'not-sure']) {
  for (const [constructionFinished, contractorItemsRemoved] of [[invalid, 'yes'], ['yes', invalid]]) {
    const state = update({ constructionFinished, contractorItemsRemoved });
    assert.equal(state.count, constructionFinished === 'yes' ? 2 : 1);
    assert.equal(state.property, false);
    assert.equal(state.canContinue, false);
    if (invalid) assert.match(state.error, /all construction is finished/);
    run('finishServiceList()');
    assert.deepEqual(routes, ['questions']);
  }
}
const ready = update({ constructionFinished: 'yes', contractorItemsRemoved: 'yes' });
assert.equal(ready.property, false);
assert.equal(ready.canContinue, true);
const eligibility = answers();
assert.equal(eligibility.propertyStatus, 'renovated');
assert.equal(recommendResidentialService(eligibility).serviceKey, 'post');
assert.equal(update({ contractorItemsRemoved: 'no' }).canContinue, false);
assert.equal(answers().propertyStatus, 'occupied');
update({ contractorItemsRemoved: 'yes' });
run('finishServiceList()');
assert.deepEqual(routes, ['questions', 'home']);
assert.equal(ctx.propertyTypeForm.hidden, false);
assert.equal(ctx.homeList.hidden, true);
assert.equal(ctx.eligibilityContinue.hidden, true);
ctx.form.elements.propertyType.value = 'house';
run('syncHomeProperty()');
assert.equal(ctx.unitCountForm.hidden, false);
assert.equal(ctx.homeList.hidden, true);
ctx.form.elements.unitCount.value = '1';
ctx.form.elements.houseFloorSelection.value = '["First floor"]';
run('syncHomeProperty()');
assert.equal(ctx.homeList.hidden, false);
ctx.form.elements.houseFloorSelection.value = '[]';
run('syncHomeProperty()');
assert.equal(ctx.homeList.hidden, true);
assert.equal(ctx.eligibilityContinue.hidden, true);

const normalize = vm.runInNewContext(
  section('  const restoreBookingDraft =', '    suspendDraftSaving = true;') + 'return draft; }; restoreBookingDraft',
  { serviceArea: { normalize: zip => zip }, canUseInstantQuoteZip: () => true }
);
const draft = {
  fields: { zip: '11421', requestedService: 'post', propertyStatus: 'occupied', schedule: 'old' },
  state: { serviceKey: 'standard', package: {}, pricingMode: 'standard_formula', unitDetails: [{ bedrooms: 2 }] }
};
const recovered = normalize(draft);
assert.equal(recovered.view.serviceChoiceMode, true);
assert.equal(recovered.state.serviceKey, 'post');
assert.equal(recovered.fields.schedule, '');
assert.equal(recovered.state.package, undefined);
assert.equal(recovered.state.unitDetails[0].bedrooms, 2);
Object.assign(draft.fields, eligibility);
assert.equal(normalize(draft).state.package, undefined);
Object.assign(draft.state, { serviceKey: 'post', pricingMode: 'post_formula' });
assert.equal(normalize(draft), draft);
console.log('Post-Construction direct link, readiness, edits and mismatched draft recovery passed.');
