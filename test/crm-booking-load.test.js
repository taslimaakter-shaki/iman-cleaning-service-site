const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../crm.js'), 'utf8');
const loadingCode = source.slice(source.indexOf('  function cancelQuoteLoad()'), source.indexOf('  function customerKey('));
const signOutCode = source.slice(source.indexOf('  function signOut()'), source.indexOf('  async function login('));
const quoteRenderCode = source.slice(source.indexOf('  function renderQuotes()'), source.indexOf('  function walkthroughVisit('));

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture() {
  const state = { token: 'test-key', bookings: [], quotes: [], quotesLoading: false, quotesError: '' };
  const nodes = new Map();
  const $ = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { hidden: false, textContent: '', innerHTML: '', reset() {} });
    return nodes.get(selector);
  };
  const requests = [], overlays = [];
  let bookingError;
  const context = {
    state, $, AbortController, sessionStorage: { removeItem() {} },
    app: {}, loginView: {}, voiceDevice: null, activeCall: null,
    deleteQuoteDialog: {}, dialog: {}, dialerDialog: {}, messageDialog: {},
    showLoading: value => overlays.push(value),
    renderAll() {}, renderCounts() {}, renderWalkthroughs() {}, renderTrash() {}, renderCustomers() {}, renderMarketing() {},
    renderQuoteFilters() {}, filteredQuotes: () => state.quotes,
    quoteRow: quote => quote.id, mobileQuote: quote => quote.id,
    api: async (url, options) => {
      if (url === '/api/crm/quotes') {
        const pending = deferred();
        requests.push({ ...pending, signal: options.signal });
        return pending.promise;
      }
      if (url === '/api/crm/bookings') {
        if (bookingError) throw bookingError;
        return { bookings: [{ id: 'TEST-BOOKING', status: 'Confirmed' }] };
      }
      return {};
    }
  };
  vm.createContext(context);
  vm.runInContext(`let quoteLoad = null; ${loadingCode} ${signOutCode} ${quoteRenderCode}`, context);
  return { ...context, nodes, requests, overlays, failBookings: error => { bookingError = error; } };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

(async () => {
  const olderHtml = { $: () => null };
  vm.runInNewContext(source.slice(source.indexOf('  function renderQuoteLoading()'), source.indexOf('  async function loadQuoteHistory()')), olderHtml);
  assert.doesNotThrow(() => olderHtml.renderQuoteLoading(), 'An older cached HTML page without the new notice remains usable');
  const f = fixture();
  await f.loadBookings();
  assert.equal(f.state.bookings[0].id, 'TEST-BOOKING');
  assert.equal(f.state.quotesLoading, true, 'Quote download remains pending after bookings are usable');
  assert.deepEqual(f.overlays, [true, false], 'The blocking overlay closes without waiting for quotes');
  f.renderQuotes();
  assert.equal(f.$('[data-quotes-empty]').hidden, true, 'Pending history must not be shown as no quotes');
  assert.match(f.$('[data-quote-loading-status]').textContent, /continue managing bookings/);
  assert.equal(f.$('[data-quote-loading-status]').hidden, false);

  await f.loadBookings({ quiet: true });
  assert.equal(f.requests.length, 1, 'Refreshing a saved booking does not wait for or restart quote history');
  f.requests[0].resolve({ quotes: [{ id: 'QUOTE-1' }] });
  await settle();
  assert.equal(f.state.quotes[0].id, 'QUOTE-1');
  assert.equal(f.state.quotesLoading, false);
  assert.equal(f.$('[data-quote-loading-status]').hidden, true);
  assert.equal(f.$('[data-quotes-table]').innerHTML, 'QUOTE-1');

  await f.loadBookings();
  f.requests[1].reject(new Error('Quote service unavailable'));
  await settle();
  assert.equal(f.state.quotes[0].id, 'QUOTE-1', 'A quote failure preserves previously loaded quotes');
  assert.equal(f.state.bookings[0].id, 'TEST-BOOKING');
  assert.equal(f.state.token, 'test-key', 'A failed ancillary download does not reject authenticated booking access');
  assert.match(f.state.quotesError, /Use Refresh/);
  assert.match(f.$('[data-quote-loading-status]').className, /is-error/);

  await f.loadBookings();
  const stale = f.requests[2];
  await f.loadBookings();
  assert.equal(stale.signal.aborted, true, 'Refresh cancels the prior download');
  f.requests[3].resolve({ quotes: [{ id: 'LATEST-QUOTE' }] });
  await settle();
  stale.resolve({ quotes: [{ id: 'STALE-QUOTE' }] });
  await settle();
  assert.equal(f.state.quotes[0].id, 'LATEST-QUOTE', 'An old response cannot overwrite the newer list');

  await f.loadBookings();
  f.signOut();
  assert.equal(f.requests[4].signal.aborted, true);
  f.requests[4].resolve({ quotes: [{ id: 'PREVIOUS-SESSION' }] });
  await settle();
  assert.equal(f.state.quotes.length, 0, 'A response after sign-out cannot restore private quote data');
  assert.equal(f.state.token, '');
  assert.equal(f.state.quotesLoading, false);

  const denied = fixture();
  denied.failBookings(Object.assign(new Error('Admin token required'), { status: 401 }));
  await assert.rejects(denied.loadBookings(), error => error.status === 401);
  assert.equal(denied.state.bookings.length, 0);
  assert.equal(denied.requests.length, 0, 'Do not start quote history before core CRM access succeeds');
  assert.deepEqual(denied.overlays, [true, false]);
  console.log('CRM loading: slow/failed quotes do not block bookings; refresh, authentication and sign-out remain safe.');
})().catch(error => { console.error(error); process.exitCode = 1; });
