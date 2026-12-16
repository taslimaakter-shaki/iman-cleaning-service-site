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
const noop = () => {};
const fields = { requestedService: {}, propertyStatus: {}, constructionFinished: {}, contractorItemsRemoved: {} };
const dialog = { hidden: true };
const screening = {
  elements: { constructionFinished: { focus: noop }, contractorItemsRemoved: {} },
  reportValidity() { return Boolean(this.elements.constructionFinished.value && this.elements.contractorItemsRemoved.value); },
  addEventListener(name, handler) { this[name] = handler; }
};
const back = { addEventListener(name, handler) { this[name] = handler; } };
let propertyShown = false, status = '';
const browser = vm.createContext({
  state: {}, form: { elements: fields }, URLSearchParams, crmQuoteMode: false,
  window: { location: { search: '?service=post' }, setTimeout(fn) { fn(); }, clearTimeout: noop },
  document: { querySelector: noop, querySelectorAll: () => [back] },
  qualificationCompleteOverlay: { hidden: true, querySelector: noop }, qualificationCompleteTimer: 0,
  closeQualificationComplete: noop, wizardDialog: null, serviceChoiceMode: false, serviceChoiceButtons: [],
  movingEligibilityOverlay: { hidden: true }, postConstructionScreeningOverlay: dialog,
  postConstructionScreeningForm: screening, enterPropertyTypeChoice() { propertyShown = true; },
  setStatus(_, message) { status = message; }, syncServiceChoice: noop, syncStageProgress: noop,
  syncMobileQuestion: noop, invalidateDownstreamAfterEdit: noop, persistBookingDraft: noop
});
vm.runInContext([
  section('  const preset =', '  const serviceAddress ='),
  section('  const showQualificationComplete =', '  const showQuoteContact ='),
  section('  const enterServiceChoice =', '  const enterRecurringDetails ='),
  section('  const openPostConstructionScreening =', '  propertyTypeButtons.forEach'),
  'showQualificationComplete();'
].join('\n'), browser);
assert.equal(browser.serviceChoiceMode, true);
assert.equal(dialog.hidden, false);
back.click();
assert.equal(dialog.hidden, true);
vm.runInContext('continueWithService(value("requestedService"))', browser);
assert.equal(dialog.hidden, false);
function submit(finished, removed) {
  screening.elements.constructionFinished.value = finished;
  screening.elements.contractorItemsRemoved.value = removed;
  screening.submit({ preventDefault: noop });
}
for (const invalid of ['', 'no', 'not-sure']) {
  for (const answers of [[invalid, 'yes'], ['yes', invalid]]) {
    submit(...answers);
    assert.equal(dialog.hidden, false);
    assert.equal(propertyShown, false);
    if (invalid) assert.match(status, /all construction work is finished/);
  }
}
submit('yes', 'yes');
assert.equal(propertyShown, true);
assert.equal(dialog.hidden, true);
const eligibility = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value]));
assert.equal(recommendResidentialService(eligibility).serviceKey, 'post');
vm.runInContext('openPostConstructionScreening()', browser);
submit('yes', 'no');
assert.equal(fields.contractorItemsRemoved.value, '');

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
console.log('Post-Construction direct link, readiness, Back and mismatched draft recovery passed.');
