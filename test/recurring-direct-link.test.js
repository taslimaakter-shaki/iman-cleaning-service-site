const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('book-now.js', 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const noop = () => {};
const initialButtons = ['yes', 'no'].map(recurringInitial => ({
  dataset: { recurringInitial }, classList: { toggle: noop }, setAttribute: noop, focus: noop, closest: noop,
  addEventListener(name, fn) { this[name] = fn; }
}));
const order = { value: '', focus: noop };
const reference = { hidden: true }, panel = { hidden: true }, overlay = { hidden: true, querySelector: noop };
const fields = { requestedService: {}, propertyStatus: {}, propertyType: {}, recurringOrderNumber: order,
  recurringPlan: { value: '', focus: noop } };
const lookups = [];
let message = '', propertyShown = false;
const browser = vm.createContext({
  state: {}, form: { elements: fields }, URLSearchParams, crmQuoteMode: false,
  window: { location: { search: '?service=recurring' }, setTimeout(fn) { fn(); }, clearTimeout: noop },
  document: { querySelector: () => ({}) }, wizardDialog: null,
  qualificationCompleteOverlay: overlay, qualificationCompleteTimer: 0,
  closeQualificationComplete() { overlay.hidden = true; },
  recurringDetailsMode: false, recurringFirstVisit: {}, repeatVerification: {},
  finishServiceList() { propertyShown = true; }, skipApartmentCount: () => true,
  revealServiceAnswer() { vm.runInContext('syncRecurringDetails()', browser); },
  resetRepeatVerification: noop, invalidateDownstreamAfterEdit: noop,
  recurringInitialButtons: initialButtons, recurringInitialAnswer: '', recurringReference: reference,
  recurringOrderNumberInput: order, recurringVerifiedOrder: '', recurringPlanPanel: panel,
  recurringPlanContext: null, recurringPlanSummary: {}, recurringManualEntry: { checked: false },
  recurringRepeatChallenge: '', recurringWelcomeName: null, recurringWelcomeOverlay: null,
  syncMobileQuestion: noop, status: {}, setStatus(_, text) { message = text; },
  fetch: async (url, options) => {
    assert.equal(url, '/api/booking/recurring-discount');
    const body = JSON.parse(options.body);
    lookups.push(body);
    return { ok: true, json: async () => ({ plan: body.recurringPlan, locked: false }) };
  }
});

async function run() {
  const next = vm.runInContext([
    section('  const preset =', '  const serviceAddress ='),
    section('  const recurringServiceStep =', '  recurringManualEntry.addEventListener'),
    section('  const showQualificationComplete =', '  const showQuoteContact ='),
    section('  const enterRecurringDetails =', '  const enterPropertyTypeChoice ='),
    'showQualificationComplete();',
    'async () => {',
    section('    if (recurringDetailsMode) {\n      if (recurringInitialAnswer', '    if (!crmQuoteMode && (propertyTypeMode'),
    '}'
  ].join('\n'), browser);
  assert.equal(overlay.hidden, true);
  assert.equal(browser.recurringDetailsMode, true);
  assert.equal(propertyShown, false);
  await next();
  assert.match(message, /initial cleaning/);
  initialButtons[0].click();
  assert.equal(reference.hidden, false);
  await next();
  assert.match(message, /order number or booking reference/);
  assert.equal(lookups.length, 0);
  order.value = ' 12345678 ';
  await next();
  assert.equal(panel.hidden, false);
  assert.equal(propertyShown, false);
  fields.recurringPlan.value = 'weekly';
  assert.equal(vm.runInContext('recurringServiceStep()', browser), 'property');
  await next();
  assert.equal(propertyShown, false, 'A plan alone cannot skip the property questions');
  fields.propertyType.value = 'apartment';
  await next();
  assert.deepEqual(lookups.map(l => [l.previousOrderNumber, l.recurringPlan]),
    [['12345678', ''], ['12345678', 'weekly']]);
  assert.equal(propertyShown, true);

  const normalizeDraft = vm.runInNewContext(
    section('  const restoreBookingDraft =', '    suspendDraftSaving = true;') + 'return draft; }; restoreBookingDraft',
    { serviceArea: { normalize: zip => zip }, canUseInstantQuoteZip: () => true }
  );
  const draft = {
    fields: { zip: '11421', requestedService: 'recurring', recurringOrderNumber: '', recurringPlan: '' },
    view: { conditionMode: true }, state: { highestStageReached: 5, unitDetails: [{ bedrooms: 2 }] }
  };
  const recovered = normalizeDraft(draft);
  assert.equal(recovered.view.recurringDetailsMode, true);
  assert.equal(recovered.state.highestStageReached, 2);
  assert.equal(recovered.state.unitDetails[0].bedrooms, 2);
  draft.fields.recurringOrderNumber = '12345678';
  draft.fields.recurringPlan = 'weekly';
  assert.equal(normalizeDraft(draft), draft);
  console.log('Recurring direct link requires a previous order and plan. Incomplete drafts return to verification.');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
