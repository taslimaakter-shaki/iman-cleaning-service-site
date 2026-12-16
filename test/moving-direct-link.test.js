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
const noop = () => {};
const fields = { requestedService: {}, propertyStatus: {}, movingDirection: {}, emptyByService: {} };
const dialog = { hidden: true };
const complete = { hidden: true, querySelector: noop };
const moving = {
  elements: { movingDirection: { focus: noop }, movingEmpty: {} },
  addEventListener(name, handler) { this[name] = handler; },
  reportValidity() { return Boolean(this.elements.movingDirection.value && this.elements.movingEmpty.value); }
};
const back = { addEventListener(name, handler) { this[name] = handler; } };
let propertyShown = false, redirect = '';
const browser = vm.createContext({
  state: {}, form: { elements: fields, dataset: {} }, URLSearchParams, crmQuoteMode: false,
  window: { location: { search: '?service=move' }, setTimeout(fn) { fn(); }, clearTimeout: noop,
    ImanBookingConditions: conditions },
  document: { querySelectorAll: () => [back], querySelector: noop },
  qualificationCompleteOverlay: complete, qualificationCompleteTimer: 0,
  closeQualificationComplete() { complete.hidden = true; },
  serviceChoiceButtons: [], serviceChoiceMode: false, wizardDialog: null,
  movingEligibilityOverlay: dialog, movingEligibilityForm: moving, movingEligibilityStatus: null,
  postConstructionScreeningOverlay: { hidden: true },
  enterPropertyTypeChoice() { propertyShown = true; },
  showQualificationRedirect(reason) { redirect = reason; },
  syncMobileQuestion: noop, setStatus: noop, syncServiceChoice: noop,
  syncStageProgress: noop, persistBookingDraft: noop, invalidateDownstreamAfterEdit: noop
});
vm.runInContext([
  section('  const preset =', '  const serviceAddress ='),
  section('  const showQualificationComplete =', '  const showQuoteContact ='),
  section('  const enterServiceChoice =', '  const enterRecurringDetails ='),
  section('  const openMovingEligibility =', '  const closePostConstructionScreening ='),
  'showQualificationComplete();'
].join('\n'), browser);
assert.equal(complete.hidden, true);
assert.equal(dialog.hidden, false);
assert.equal(browser.serviceChoiceMode, true);
assert.equal(propertyShown, false);
assert.equal(fields.propertyStatus.value, 'occupied');
back.click();
assert.equal(dialog.hidden, true);
vm.runInContext('continueWithService(value("requestedService"))', browser);
assert.equal(dialog.hidden, false, 'Continue after Back must still require the two answers');

function answer(direction, empty) {
  moving.elements.movingDirection.value = direction;
  moving.elements.movingEmpty.value = empty;
  moving.submit({ preventDefault: noop });
}
answer('', 'yes');
answer('move-in', '');
assert.equal(dialog.hidden, false);
assert.equal(propertyShown, false);
answer('move-out', 'no');
assert.equal(redirect, 'moving_not_empty');
assert.equal(fields.requestedService.value, '');
assert.equal(propertyShown, false);

for (const direction of ['move-in', 'move-out']) {
  vm.runInContext('openMovingEligibility()', browser);
  answer(direction, 'yes');
  assert.equal(dialog.hidden, true);
  assert.equal(propertyShown, true);
  const eligibility = Object.fromEntries(Object.entries(fields).map(([name, control]) => [name, control.value]));
  assert.equal(eligibility.movingDirection, direction);
  assert.equal(eligibility.emptyByService, 'yes');
  assert.equal(recommendResidentialService(eligibility).serviceKey, 'move');
  for (const invalid of [{ movingDirection: '' }, { movingDirection: 'other' },
    { emptyByService: undefined }, { emptyByService: 'no' }]) {
    assert.equal(recommendResidentialService({ ...eligibility, ...invalid }).type, 'ineligible');
  }
  propertyShown = false;
}
vm.runInContext('openMovingEligibility()', browser);
answer('move-out', 'no');
assert.equal(fields.emptyByService.value, '');
assert.equal(fields.movingDirection.value, '');
browser.crmQuoteMode = true;
vm.runInContext('continueWithService("move")', browser);
assert.equal(dialog.hidden, true);
assert.equal(propertyShown, true);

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
console.log('Moving Cleaning direct link, eligibility, Back, CRM and draft recovery passed.');
