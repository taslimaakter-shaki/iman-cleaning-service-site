const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const shared = require('../api/booking/_shared');
let booking, events, result;
let storageResponse;
const storeModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, 'api/booking/_additional-store.js'), 'utf8'), {
  module: storeModule, AbortSignal,
  process: { env: { SUPABASE_URL: 'https://storage.example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only' } },
  fetch: async (url, options) => {
    assert.equal(url, 'https://storage.example.test/rest/v1/rpc/iman_completion_invoice_plan');
    assert.equal(JSON.parse(options.body).p_booking_id, booking.id);
    events.push('hold invoice');
    const response = storageResponse();
    if (response.ok) booking.estimate.additionalWork = { staffPlanned: true };
    return response;
  }
});

const routeModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, 'api/crm/[action].js'), 'utf8'), {
  module: routeModule, exports: routeModule.exports, URL, Date, Intl, console,
  process: { env: { ADMIN_TOKEN: 'test-only' } },
  require: name => {
    if (name === '../booking/_shared') return {
      ...shared,
      json: (_, status, body) => { result = { status, body }; },
      readJsonBody: async request => request.body,
      getBooking: async () => booking,
      updateBooking: async (id, changes) => { Object.assign(booking, changes); events.push('complete'); }
    };
    if (name === '../booking/_additional-store') return storeModule.exports;
    if (name === '../booking/_payments') return {
      captureRemainingBalance: async () => {
        assert.equal(booking.estimate.additionalWork.staffPlanned, true);
        events.push('capture balance');
        Object.assign(booking.estimate.payment, { status: 'paid', paidCents: 29186, remainingCents: 0 });
        return { status: 'captured' };
      }
    };
    if (name === '../booking/_completion-receipt') return {
      sendCompletionReceipt: async () => {
        assert.equal(booking.status, 'Completed');
        assert.equal(booking.estimate.additionalWork.staffPlanned, true);
        events.push('invoice held');
        return { status: 'awaiting_additional_work', sent: false };
      }
    };
    if (name === '../booking/_review-request') return {
      cancelPendingReviewRequest: async () => ({ status: 'not_scheduled' })
    };
    if (name === '../booking/_additional-work') return {
      sendAdditionalWorkOffer: async () => { throw new Error('Staff work must not send a customer approval link'); }
    };
    return name.startsWith('.') ? require(path.resolve(root, 'api/crm', name)) : require(name);
  }
});

function reset() {
  booking = { id: 'MOCK-EMPTY-RESPONSE', status: 'In progress', estimate: {
    payment: { status: 'deposit_paid', totalCents: 29186, paidCents: 7297, remainingCents: 21889 }
  } };
  events = [];
  result = undefined;
}
const request = {
  query: { action: 'bookings' }, method: 'PATCH',
  headers: { host: 'example.test', origin: 'https://example.test', 'x-admin-token': 'test-only' },
  body: { id: 'MOCK-EMPTY-RESPONSE', expectedStatus: 'In progress', status: 'Completed', planAdditionalWork: true }
};

(async () => {
  reset();
  // PostgREST returns 204 with no body for the invoice-plan function's RETURNS void.
  storageResponse = () => new Response(null, { status: 204 });
  await routeModule.exports(request, { setHeader() {} });
  assert.equal(result.status, 200);
  assert.equal(result.body.additionalWork.status, 'ready_for_staff');
  assert.equal(result.body.completionReceipt.status, 'awaiting_additional_work');
  assert.deepEqual(events, ['hold invoice', 'capture balance', 'complete', 'invoice held']);
  assert.equal(booking.status, 'Completed');

  for (const response of [
    () => new Response('<html>upstream error</html>', { status: 200 }),
    () => new Response(null, { status: 503 }),
    () => new Response(JSON.stringify({ code: 'P0001', message: 'The original invoice is already processing.' }), { status: 400 })
  ]) {
    reset();
    storageResponse = response;
    await routeModule.exports(request, { setHeader() {} });
    assert.ok([409, 503].includes(result.status));
    assert.match(result.body.error, /invalid response|already processing/);
    assert.deepEqual(events, ['hold invoice']);
    assert.equal(booking.status, 'In progress');
    assert.equal(booking.estimate.payment.remainingCents, 21889);
  }

  reset();
  storageResponse = () => new Response(JSON.stringify({ saved: true }), { status: 200 });
  assert.equal((await storeModule.exports.rpc('iman_completion_invoice_plan', { p_booking_id: booking.id })).saved, true);
  console.log('CRM completion: empty 204 success continues; malformed/error responses stop before payment and return readable errors.');
})().catch(error => { console.error(error); process.exitCode = 1; });
