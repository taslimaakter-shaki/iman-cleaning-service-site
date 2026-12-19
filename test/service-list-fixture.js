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

// Exercise the same direct-link route, list rendering and submission gate as the form.
module.exports = function serviceListFixture(service) {
  const fields = Object.fromEntries(['requestedService', 'propertyStatus', 'movingDirection', 'emptyByService',
    'constructionFinished', 'contractorItemsRemoved', 'propertyType', 'unitCount', 'houseFloorSelection'].map(name => [name, { value: '' }]));
  const serviceScreens = ['move', 'move', 'post', 'post'].map(serviceScreen => ({
    dataset: { serviceScreen }, hidden: true, error: {},
    querySelector(selector) { return selector === '.booking-eligibility-error' ? this.error : { setAttribute: noop, removeAttribute: noop }; }
  }));
  const routes = [];
  const propertyTypeForm = { hidden: true };
  const ctx = vm.createContext({
    state: { unitDetails: [] }, form: { elements: fields, dataset: {}, querySelector: noop }, URLSearchParams, crmQuoteMode: false,
    window: { location: { search: '?service=' + service } }, document: {querySelector: noop},
    serviceScreens, propertyList: { hidden: true }, propertyTypeForm, unitCountForm: { hidden: true },
    homeList: { hidden: true, replaceChildren: noop },
    recurringDetailsMode: false, eligibilityContinue: { style: {} }, eligibilityButtonLabel: {},
    syncAnswerChoices: noop, syncPropertyTypeChoice: noop, setStatus: noop, syncStageProgress: noop,
    prepareUnitCount: noop, syncUnitCount: noop, syncHomeList: noop,
    enterServiceQuestions() { routes.push('questions'); },
    enterUnitCountChoice() { routes.push('units'); },
    enterQuoteDetails() { routes.push('home'); run('syncHomeProperty()'); }
  });
  const run = code => vm.runInContext(code, ctx);
  run([
    section('  const preset =', '  const serviceAddress ='),
    section('  const qualificationRedirects =', '  const preset ='),
    section('  const showQualificationComplete =', '  const showQuoteContact ='),
    section('  const selectedUnitCount =', '  const clearRemovedAdditionalRooms ='),
    section('  const skipApartmentCount =', '  const prepareUnitCount ='),
    section('  const serviceScreening =', '  const syncMobileQuestion ='),
    'showQualificationComplete(); syncServiceList();'
  ].join('\n'));
  assert.deepEqual(routes, ['questions']);
  assert.equal(fields.requestedService.value, service);
  assert.equal(propertyTypeForm.hidden, true);
  assert.equal(ctx.eligibilityContinue.hidden, true);
  assert.equal(serviceScreens.filter(row => !row.hidden).length, 1);
  const update = changes => {
    for (const [name, value] of Object.entries(changes)) fields[name].value = value;
    run('syncServiceList()');
    const visible = serviceScreens.filter(row => !row.hidden);
    assert.ok(visible.every(row => row.dataset.serviceScreen === service));
    return { count: visible.length, error: visible.at(-1).error.textContent, property: !propertyTypeForm.hidden,
      canContinue: !ctx.eligibilityContinue.hidden };
  };
  return { routes, update, ctx, run,
    answers: () => Object.fromEntries(Object.entries(fields).map(([name, control]) => [name, control.value])) };
};
