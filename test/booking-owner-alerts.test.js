const assert = require('node:assert/strict');
const { Readable } = require('node:stream');

Object.assign(process.env, {
  BOOKING_MANAGEMENT_SECRET: 'test-only',
  SUPABASE_URL: 'https://db.example.test', SUPABASE_SERVICE_ROLE_KEY: 'test-only',
  QUOTE_EMAIL_TO: 'owner@example.test', FORM_NOTIFICATION_TO: '+12125550101',
  TWILIO_ACCOUNT_SID: 'test', TWILIO_AUTH_TOKEN: 'test', TWILIO_FROM_NUMBER: '+12125550102'
});
const emails = [], texts = [];
global.fetch = async (url, { body }) => {
  assert.equal(url, 'https://api.twilio.com/2010-04-01/Accounts/test/Messages.json');
  texts.push(Object.fromEntries(new URLSearchParams(body)));
  return { ok: true, text: async () => JSON.stringify({ sid: 'mock-text' }) };
};
require('../api/quote/_shared').getGoogleClients = () => ({
  gmail: { users: { messages: { send: async ({ requestBody }) => {
    emails.push(Buffer.from(requestBody.raw, 'base64url').toString());
    return { data: { id: 'mock-email' } };
  } } } }
});
const original = {
  id: 'BK-ALERT', status: 'Confirmed', client_name: 'Test Customer', email: 'customer@example.test',
  phone: '+12125550100', service_label: 'Deep Cleaning', schedule: '2035-01-08T13:00:00Z',
  estimate: { orderNumber: '12345678', teamHours: 2, total: 200, payment: { totalCents: 20000, paidCents: 5000 } }
};
let booking = structuredClone(original);
const slot = { value: '2035-01-09T13:00:00Z', label: 'January 9 at 8 AM' };
const shared = require('../api/booking/_shared');
shared.getBooking = async () => structuredClone(booking);
shared.updateBooking = async (_, patch) => (booking = { ...booking, ...patch });
shared.updateBookingEstimate = async (id, estimate) => shared.updateBooking(id, { estimate });
shared.supabaseRequest = async (_, { body }) => [await shared.updateBooking(booking.id, JSON.parse(body))];
shared.availableSlotsForPackage = async () => [slot];
shared.updateBookingGoogleCalendar = async () => ({ status: 'mock' });
const payments = require('../api/booking/_payments');
payments.cancelRemainingAuthorization = async () => ({ status: 'canceled' });
payments.refundBookingPayment = async () => ({ status: 'pending', id: 'mock-refund' });

const bookingApi = require('../api/booking/[action]');
const token = require('../api/booking/_manage').createBookingManagementToken({ bookingId: booking.id, email: booking.email });
async function submit(body, expectedStatus = 200) {
  const request = Readable.from([JSON.stringify({ token, ...body })]);
  request.method = 'POST';
  request.query = { action: 'manage' };
  const response = { setHeader() {}, end(data) { this.body = JSON.parse(data); } };
  await bookingApi(request, response);
  assert.equal(response.statusCode, expectedStatus, response.body.error);
  assert.doesNotMatch(JSON.stringify(response.body), /owner@example|12125550101|ownerEmail|ownerSms|mock-email|mock-text/);
  return response.body;
}

(async () => {
  const change = { action: 'reschedule', schedule: slot.value, acceptPolicy: true,
    policyVersion: require('../api/booking/_rescheduling').VERSION, feeCents: 0 };
  await submit({ ...change, acceptPolicy: false }, 409);
  assert.deepEqual([emails.length, texts.length], [0, 0]);
  await submit(change);
  assert.equal(booking.estimate.rescheduling.request.status, 'pending');
  assert.equal(booking.schedule, original.schedule);
  await submit(change, 409);
  assert.deepEqual([emails.length, texts.length], [1, 1]);
  for (const message of [emails[0], texts[0].Body]) {
    assert.match(message, /approval required/);
    assert.match(message, /January 9 at 8 AM/);
  }

  booking = structuredClone(original);
  const canceled = await submit({ action: 'cancel' });
  assert.equal(booking.status, 'Cancelled');
  assert.deepEqual(canceled.delivery, { email: { status: 'sent' }, sms: { status: 'sent' } });
  assert.equal((await submit({ action: 'cancel' })).alreadyCancelled, true);
  assert.deepEqual([emails.length, texts.length], [3, 3]);
  const ownerEmails = emails.filter(raw => /^To: owner@example\.test\r?$/m.test(raw));
  const ownerTexts = texts.filter(sms => sms.To === process.env.FORM_NOTIFICATION_TO);
  assert.deepEqual([ownerEmails.length, ownerTexts.length], [2, 2]);
  assert.match(ownerTexts[1].Body, /Appointment cancellation confirmed/);
  assert.match(ownerTexts[1].Body, /Canceled by: Customer/);
  for (const message of [ownerEmails[1], ownerTexts[1].Body]) {
    assert.match(message, /cancellation/i);
    assert.match(message, /Deep Cleaning/);
    assert.match(message, /January 8/);
  }
  for (const message of [...ownerEmails, ...ownerTexts.map(sms => sms.Body)]) {
    assert.match(message, /12345678/);
    assert.match(message, /Test Customer/);
    assert.doesNotMatch(message, /token=|application\/pdf/);
  }
  assert.match(emails.find(raw => raw.includes('To: customer@example.test')), /IMAN-Cancellation-Receipt.pdf/);
  assert.match(texts.find(sms => sms.To === original.phone).Body, /document=cancellation-receipt&token=/);
  console.log('Booking owner alerts passed with simulated storage, payments, calendar, Gmail and Twilio.');
})().catch(error => { console.error(error); process.exitCode = 1; });
