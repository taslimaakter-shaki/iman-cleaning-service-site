const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const filename = path.resolve(__dirname, '../api/crm/[action].js');
const realRequire = createRequire(filename);
const shared = realRequire('../booking/_shared');
const clone = value => JSON.parse(JSON.stringify(value));
const now = Date.parse('2030-09-12T06:00:00-04:00');
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
}

function fixture({ status = 'Cleaner assigned', requestStatus, secondVisit = false, failAt = 0 } = {}) {
  let booking = {
    id: 'BK-RESCHEDULE-TEST', status, schedule: shared.toZonedIso('2030-09-12', '08:00'),
    client_name: 'Test Customer', email: 'test@example.test', phone: '+15555550100',
    service: 'standard', service_label: 'Standard Cleaning', address: 'Test address',
    estimate: {
      teamHours: 1.5, manHours: 3, cleanerCount: 2, calendarReservationHours: 2.5,
      ...(secondVisit ? { secondVisitSchedule: shared.toZonedIso('2030-09-13', '08:00') } : {}),
      ...(requestStatus ? { rescheduling: { request: { status: requestStatus } } } : {}),
      payment: { status: 'deposit_paid', totalCents: 21850, depositCents: 5463, paidCents: 5463,
        remainingCents: 16387, remaining: { status: 'authorized', amountCents: 16387, paymentIntentId: 'pi_existing_test' } }
    }
  };
  const before = clone(booking), checks = [], writes = [], messages = [], calendars = [];
  const noPayment = async () => { throw new Error('Unexpected payment action'); };
  const mocks = {
    '../booking/_shared': {
      ...shared,
      getBooking: async () => clone(booking), readJsonBody: async req => req.body,
      json: (res, status, body) => Object.assign(res, { status, body }),
      assertScheduleAvailable: async (...args) => {
        checks.push(clone(args));
        if (checks.length === failAt) throw Object.assign(new Error('That appointment conflicts with another booking.'), { statusCode: 409 });
      },
      updateBooking: async (_id, patch) => { writes.push(clone(patch)); booking = { ...booking, ...clone(patch) }; },
      updateBookingEstimate: async (_id, estimate) => { writes.push({ estimate: clone(estimate) }); booking.estimate = clone(estimate); },
      updateBookingGoogleCalendar: async (...args) => { calendars.push(clone(args)); return { status: 'rescheduled' }; }
    },
    '../booking/_payments': { authorizeRemainingBalance: noPayment, cancelRemainingAuthorization: noPayment, captureRemainingBalance: noPayment, refundBookingPayment: noPayment },
    './_communications': { sendCustomerMessage: async message => { messages.push(message); return { messageId: 'test-sms' }; } }
  };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, require: name => mocks[name] || realRequire(name), Date: Clock, Intl, URL,
    console, process: { env: { ADMIN_TOKEN: 'test-admin-only' } }
  }, { filename });
  const body = { id: booking.id, bookingAction: 'save_details', clientName: booking.client_name,
    email: booking.email, phone: booking.phone, address: booking.address, serviceLabel: booking.service_label,
    scheduleLocal: '2030-09-12T11:00', totalCents: 21850, laborHours: 3, teamHours: 1.5, cleanerCount: 2 };
  return { before, checks, writes, messages, calendars, get: () => booking,
    run: async (token = 'test-admin-only') => {
      const response = { setHeader() {} };
      await module.exports({ method: 'PATCH', query: { action: 'bookings' }, headers: { 'x-admin-token': token }, body }, response);
      return response;
    }
  };
}

(async () => {
  const success = fixture();
  const response = await success.run();
  assert.equal(response.status, 200);
  assert.equal(success.get().schedule, '2030-09-12T11:00:00-04:00');
  assert.deepEqual(success.checks, [['2030-09-12T11:00:00-04:00', 2.5, success.before.id, { requireSequentialStart: false }]]);
  assert.deepEqual(success.get().estimate.payment, success.before.estimate.payment, 'Same-day rescheduling preserves paid amounts and the existing authorization');
  assert.equal(success.messages.length, 1);
  assert.match(success.messages[0].message, /11:00 AM/);
  assert.equal(success.calendars.length, 1);
  assert.equal(success.calendars[0][0].schedule, success.get().schedule);

  for (const options of [{ failAt: 1 }, { secondVisit: true, failAt: 2 }]) {
    const conflict = fixture(options);
    const result = await conflict.run();
    assert.equal(result.status, 409, 'Async schedule errors return a readable JSON response');
    assert.match(result.body.error, /conflicts/);
    assert.equal(conflict.writes.length, 0);
    assert.equal(conflict.messages.length, 0);
    assert.deepEqual(conflict.get(), conflict.before);
    if (options.secondVisit) assert.equal(conflict.checks.length, 2, 'Both visits are checked before either is changed');
  }
  for (const options of [{ status: 'In progress' }, { status: 'Completed' }, { status: 'Cancelled' }, { requestStatus: 'pending' }]) {
    const blocked = fixture(options);
    assert.equal((await blocked.run()).status, 409);
    assert.equal(blocked.checks.length, 0);
    assert.equal(blocked.writes.length, 0);
  }
  const unauthorized = fixture();
  assert.equal((await unauthorized.run('invalid')).status, 401);
  assert.equal(unauthorized.checks.length, 0);
  assert.equal(unauthorized.writes.length, 0);
  console.log('CRM rescheduling: 8 AM to 11 AM, same-day payment preservation, customer text, calendar sync, both-visit conflicts, readable errors and admin/status restrictions passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
