const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../book-now.js'), 'utf8');
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const calendar = [
  section('const selectedVisitPair =', 'const agreementContextFingerprint ='),
  section('const setStatus =', 'const accountMode ='),
  section('const isClosedBookingDate =', 'const longDate ='),
  section('const clearArrivalDiscount =', 'const applyArrivalDiscount ='),
  section('const pairedSlot =', 'visitPlanControl?.addEventListener'),
  section('const recoverAppointmentConflict =', 'let startingCheckout ='),
  'recoverAppointmentConflict'
].join('\n');

const morning = { date: '2030-09-17', value: '2030-09-17T12:00:00Z', flexibleEligible: true,
  arrivalOptions: ['morning'], arrivalPolicy: 'sequential' };
const later = { ...morning, value: '2030-09-17T18:00:00Z', arrivalOptions: ['afternoon'] };
const pair = { ...morning, fixedSecondStart: '2030-09-18T12:00:00Z' };

function fixture(rejected, responses) {
  const state = { package: { id: 'test', price: 304 }, step: 4, highestStageReached: 7,
    availableSlots: [rejected], initialSlots: [rejected], offeredVisitSlots: [rejected],
    selectedDate: rejected.date, arrivalPreference: 'morning', agreementReview: { accepted: true },
    visitPlan: rejected.fixedSecondStart ? 'two' : 'one', availableDates: [rejected.date] };
  const scheduleSelect = { value: rejected.value, replaceChildren() { this.value = ''; }, add() {} };
  const notice = { dataset: {}, focus() {}, append(button) { this.retry = button; } };
  let draft;
  const recover = vm.runInNewContext(calendar, {
    state, scheduleSelect, visitPlanControl: null, arrivalOptions: null, appointmentConflict: notice,
    value: () => scheduleSelect.value, Option: class {},
    document: { createElement: () => ({ addEventListener(name, callback) { this[name] = callback; } }) },
    resetAgreementReview() { state.agreementReview.accepted = false; },
    goToStep(step) { state.step = step; },
    renderCalendar() {}, renderTimeSlots() {}, setSchedulerStatus() {}, persistBookingDraft() {},
    saveBookingDraft({ immediate }) { if (immediate) draft = JSON.stringify(state); },
    availabilityRequest: async () => {
      const slots = responses.shift();
      if (slots instanceof Error) throw slots;
      return { ok: true, json: async () => ({ slots }) };
    }
  });
  const reject = () => recover({ packageId: 'test', schedule: rejected.value, secondSchedule: rejected.fixedSecondStart });
  return { state, scheduleSelect, notice, reject, draft: () => draft };
}

async function test() {
  const single = fixture(morning, [[morning, later]]);
  const pending = single.reject();
  assert.equal(single.state.step, 3);
  assert.equal(single.state.highestStageReached, 6);
  assert.equal(single.scheduleSelect.value, '');
  assert.equal(single.state.agreementReview.accepted, false);
  assert(!single.draft().includes(morning.value), 'Clear even the saved draft before availability returns');
  await pending;
  assert.equal(single.state.package.price, 304);
  assert.deepEqual(Array.from(single.state.availableSlots), [later]);
  assert.deepEqual(Array.from(single.state.initialSlots), [later]);
  assert.equal(single.state.selectedDate, '');

  const replacement = { ...pair, fixedSecondStart: '2030-09-18T14:00:00Z' };
  const split = fixture(pair, [[morning, pair, replacement]]);
  await split.reject();
  assert.equal(split.state.visitPlan, 'two');
  assert.deepEqual(Array.from(split.state.availableSlots), [replacement]);
  assert.deepEqual(Array.from(split.state.offeredVisitSlots), [morning, replacement]);

  for (const result of [new Error('Offline'), [], [morning]]) {
    const failed = fixture(morning, [result, [later]]);
    await failed.reject();
    assert.equal(failed.state.availableDates.length, 0);
    assert.equal(failed.scheduleSelect.value, '');
    assert.equal(failed.notice.retry.type, 'button');
    await failed.notice.retry.click();
    assert.deepEqual(Array.from(failed.state.availableSlots), [later]);
  }

  const newer = fixture(morning, [[later]]);
  const refreshing = newer.reject();
  newer.state.availableSlots = [pair];
  await refreshing;
  assert.deepEqual(newer.state.availableSlots, [pair], 'A late refresh must preserve newer choices');
  console.log('Checkout conflict clears stale appointments, preserves alternatives and supports retry.');
}
test().catch(error => { console.error(error); process.exitCode = 1; });
