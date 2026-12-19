const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createHolidayOffer } = require('../booking-holiday-offer');
const { applyPromotion, PROMOTIONS } = require('../api/booking/_promo');
const { calculateHourlyCleaningQuote, packageForClient } = require('../api/booking/_shared');

const html = fs.readFileSync('book-now.html', 'utf8');
const source = fs.readFileSync('book-now.js', 'utf8');
assert.doesNotMatch(html, /Flexible arrival discount|Applied before tax|data-(?:quote|checkout)-arrival-discount/i);
assert.doesNotMatch(source, /data-(?:quote|checkout)-arrival-discount/);
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert(start >= 0 && end > start, from);
  return source.slice(start, end);
};
const code = [
  section('  const sendSavedQuote =', '  const openSameDayDialog ='),
  section('  const automaticPromotion =', '  const localDate ='),
  section('  const applyPromoData =', '  document.querySelector("[data-continue-contact]")'),
  'calculateAndShowQuote'
].join('\n');
const original = calculateHourlyCleaningQuote(4);
const holiday = packageForClient(applyPromotion(original, PROMOTIONS.HOLIDAY5));
const noop = () => {};
const tick = () => new Promise(resolve => setImmediate(resolve));
function fixture({ promo = PROMOTIONS.HOLIDAY5, crm = false, failed = false } = {}) {
  const state = { step: 1, serviceKey: 'hourly', pricingMode: 'hourly_formula', unitDetails: [{ hours: 4 }] };
  const events = [], listeners = {}, requests = [];
  const dialog = {
    querySelector: key => ({ addEventListener: (_, fn) => { listeners[key] = fn; } }),
    addEventListener: (name, fn) => { listeners[name] = fn; },
    showModal() { this.open = true; events.push('offer'); },
    close() { this.open = false; listeners.close(); }
  };
  const offer = createHolidayOffer({ dialog, now: () => Date.parse('2026-12-18T18:00:00Z') });
  let finish;
  const context = {
    state, URL, crmQuoteMode: crm, window: { location: { origin: 'https://example.test' }, imanHolidayOffer: offer },
    document: { querySelector: () => ({ focus: noop }) }, quoteContactForm: { elements: {} },
    quoteContactOverlay: { hidden: false }, value: () => '', setStatus: noop,
    resetAppointmentSelection: noop, resetAgreementReview: noop, clearArrivalDiscount: noop,
    arrivalOption: noop, closeQuoteContact: noop, showSavedQuoteDelivery: noop, syncQuotedServiceCopy: noop,
    routeToResidentialReview: () => false, packageWithoutPromo: () => original,
    renderQuoteOverview(pkg) { events.push('price ' + pkg.price); }, renderPriceBreakdown: noop,
    goToStep(step) { state.step = step; events.push('step ' + step); },
    availabilityRequest: async () => ({ ok: !failed, json: async () => ({ package: original }) }),
    fetch: async (url, options) => {
      if (url.endsWith('/promo')) return { ok: true, json: async () => ({ valid: true, ...promo }) };
      assert.equal(url, '/api/booking/saved-quote');
      requests.push(JSON.parse(options.body));
      return new Promise(resolve => {
        finish = (pkg = holiday, id = 'abc') => resolve({ ok: true, json: async () => ({
          package: pkg, quoteId: id, quoteUrl: 'https://example.test/book-now.html?quote=previous'
        }) });
      });
    }
  };
  const submit = vm.runInNewContext(code, context);
  return { state, submit, requests, events, listeners, finish: (...args) => finish(...args) };
}

(async () => {
  for (const close of ['[data-holiday-continue]', '[data-holiday-close]', 'cancel']) {
    const f = fixture(), result = f.submit();
    await tick();
    assert.deepEqual(f.events, ['offer'], 'The popup precedes pricing even with slow quote delivery');
    assert.equal(f.requests[0].promoCode, 'HOLIDAY5');
    const saving = f.state.pendingQuoteSave.done;
    if (close !== 'cancel') {
      f.finish();
      await saving;
      assert.deepEqual(f.events, ['offer'], 'A fast save must not reveal the quote before dismissal');
    }
    f.listeners[close]({ preventDefault: noop });
    await result;
    assert.deepEqual(f.events, ['offer', 'price 304', 'step 2']);
    if (close === 'cancel') {
      f.finish();
      await saving;
    }
    f.state.step = 1;
    const edit = f.submit();
    await tick();
    assert.equal(f.requests[1].previousQuoteToken, 'previous');
    f.finish();
    await tick();
    assert.equal(f.state.step, 2, 'The same saved quote must reopen without a second dismissal');
    await edit;
    assert.equal(f.events.filter(e => e === 'offer').length, 1, 'No repeat for the same saved quote');
  }
  for (const options of [{ promo: PROMOTIONS.RETURNING5 }, { crm: true }]) {
    const f = fixture(options);
    await f.submit();
    assert.equal(f.state.step, 2);
    assert(!f.events.includes('offer'));
    f.finish();
    await f.state.pendingQuoteSave.done;
    assert(!f.events.includes('offer'));
  }
  const failed = fixture({ failed: true });
  await assert.rejects(failed.submit(), /could not be loaded/);
  assert.deepEqual(failed.events, []);
  assert.equal(failed.requests.length, 0);
  console.log('Holiday popup precedes quote display and supports slow saves, dismissal, edits and ineligible flows.');
})().catch(error => { console.error(error); process.exitCode = 1; });
