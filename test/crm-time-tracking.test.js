const assert = require("assert");
const { Readable } = require("node:stream");
const shared = require("../api/booking/_shared");
const messages = [];
const visit = { id:"test-visit",status:"Confirmed",estimate:{payment:{status:"deposit_paid",paidCents:10000}} };
shared.getBooking = async () => visit;
shared.updateBooking = async (_, patch) => Object.assign(visit, patch);
shared.updateBookingEstimate = async (_, estimate) => { visit.estimate = estimate; };
require("../api/crm/_communications").sendCustomerMessage = async data => { messages.push(data); return {}; };
require("../api/booking/_additional-approval").clockOrder = async () => ({
  transitionApplied:true, timeTracking:{ entries:[{clockInAt:"2026-09-02T13:00:00Z",clockOutAt:"2026-09-02T14:00:00Z",seconds:3600}] }
});
let roster = [];
require("../api/booking/_additional-store").request = async path => {
  assert.match(path,/^staff_desk_assignments/);
  return [{employee_ids:roster}];
};
const handler = require("../api/crm/[action]");
const {
  buildTimeTracking,
  hasPaidDeposit,
  shouldResetAuthorizationForReschedule
} = handler._test;

const paidBooking = {
  estimate: {
    total: 400,
    payment: { status: "deposit_paid", paidCents: 10000, depositCents: 10000 }
  }
};
const unpaidBooking = { estimate: { total: 400 } };

assert.strictEqual(hasPaidDeposit(paidBooking), true);
assert.strictEqual(hasPaidDeposit(unpaidBooking), false);

const clockedIn = buildTimeTracking({}, "clock_in", new Date("2026-09-02T13:00:00.000Z"));
assert.strictEqual(clockedIn.clockedIn, true);
assert.strictEqual(clockedIn.entries.length, 1);

const breakStarted = buildTimeTracking(clockedIn, "break_in", new Date("2026-09-02T14:00:00.000Z"));
assert.strictEqual(breakStarted.onBreak, true);
assert.strictEqual(breakStarted.entries[0].breaks.length, 1);
assert.throws(() => buildTimeTracking(breakStarted, "break_in"), /already on a break/i);
assert.throws(() => buildTimeTracking(breakStarted, "clock_out"), /End the active break/i);

const breakEnded = buildTimeTracking(breakStarted, "break_out", new Date("2026-09-02T14:20:00.000Z"));
assert.strictEqual(breakEnded.onBreak, false);
assert.strictEqual(breakEnded.totalBreakMinutes, 20);
assert.strictEqual(breakEnded.entries[0].breaks[0].minutes, 20);

const clockedOut = buildTimeTracking(breakEnded, "clock_out", new Date("2026-09-02T15:35:00.000Z"));
assert.strictEqual(clockedOut.clockedIn, false);
assert.strictEqual(clockedOut.totalMinutes, 155);
assert.strictEqual(clockedOut.totalBreakMinutes, 20);
assert.strictEqual(clockedOut.workedMinutes, 135);
assert.strictEqual(clockedOut.entries[0].minutes, 155);

assert.throws(() => buildTimeTracking(clockedIn, "clock_in"), /already clocked in/i);
assert.throws(() => buildTimeTracking({}, "clock_out"), /Clock in before/i);
assert.throws(() => buildTimeTracking({}, "break_in"), /Clock in before/i);
assert.throws(() => buildTimeTracking(clockedIn, "break_out"), /Start a break before/i);

const noBreakClockOut = buildTimeTracking(clockedIn, "clock_out", new Date("2026-09-02T14:00:00.000Z"));
assert.strictEqual(noBreakClockOut.workedMinutes, 60, "breaks should remain optional");
const rescheduleNow = new Date("2026-09-23T12:00:00.000Z");
assert.strictEqual(shouldResetAuthorizationForReschedule(
  "2026-09-24T12:00:00.000Z",
  "2026-09-28T12:00:00.000Z",
  rescheduleNow
), true);
assert.strictEqual(shouldResetAuthorizationForReschedule(
  "2026-09-24T12:00:00.000Z",
  "2026-09-24T11:59:59.000Z",
  rescheduleNow
), false);
assert.strictEqual(shouldResetAuthorizationForReschedule(
  "2026-09-24T12:00:00.000Z",
  "2026-09-24T12:00:00.000Z",
  rescheduleNow
), false);

async function record(action,clockAction,expected = 200) {
  const body = {id:visit.id,bookingId:visit.id,orderId:"order",clockAction};
  const req = Object.assign(Readable.from([JSON.stringify(body)]),{
    method:action === "bookings" ? "PATCH" : "POST",query:{action},
    headers:{"x-admin-token":process.env.ADMIN_TOKEN}
  });
  const res = {setHeader(){},end(data){this.body=JSON.parse(data);}};
  await handler(req,res);
  assert.strictEqual(res.statusCode,expected,JSON.stringify(res.body));
  assert.ok(!res.body.customerNotification);
}

(async () => {
  process.env.ADMIN_TOKEN = "local-test-only";
  for (const event of ["clock_in","break_in","break_out","clock_out"]) await record("bookings",event);
  for (const event of ["clock_in","clock_out"]) await record("additional-work",event);
  assert.ok(visit.estimate.timeTracking.entries[0].clockOutAt);
  assert.ok(visit.estimate.timeTracking.entries[0].breaks[0].breakOutAt);
  roster = ["IMAN-000001"];
  await record("bookings","clock_in",409);
  assert.strictEqual(visit.estimate.timeTracking.entries.length,1);
  assert.deepStrictEqual(messages,[]);
  console.log("CRM time tracking stays internal for team clocks, breaks and additional work.");
})().catch(error => {console.error(error);process.exitCode=1;});
