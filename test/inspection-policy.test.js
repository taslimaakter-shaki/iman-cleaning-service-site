const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { AGREEMENT_VERSION, PREVIOUS_VERSION, QUESTION, inspectionNotice } = require("../api/booking/_inspection-policy");
const { buildSections } = require("../api/booking/_confirmation-pdf");
const { buildCustomerEmail } = require("../api/quote/_payment-record");
const { buildReminderEmail } = require("../api/booking/_notifications");
const read = file => fs.readFileSync(require.resolve("../" + file), "utf8");
const html = read("book-now.html");
const client = read("book-now.js");
const agreement = read("agreement.html");
const previous = "2026-10-30-arrival-rescheduling-v2";
assert.equal(require("../api/booking/_checkout")._test.AGREEMENT_VERSION, AGREEMENT_VERSION);
assert(client.includes(`const AGREEMENT_VERSION = "${AGREEMENT_VERSION}"`));
assert(agreement.includes(`data-agreement-version="${AGREEMENT_VERSION}"`));
assert.match(agreement, /id="final-inspection">17\. Final walkthrough and 100% Satisfaction Guarantee/);
assert.match(agreement, /Raise concerns during the walkthrough/);
assert.match(agreement, /If you are not available, please inspect the property promptly after completion/);
assert.match(agreement, /Report additional concerns within 24 hours of service completion/);
assert.match(agreement, /complimentary reclean of missed or inadequately cleaned areas within the original agreed service scope/);
assert.match(agreement, /No full or partial refund is issued solely for such dissatisfaction unless required by applicable law/);
assert(html.includes(QUESTION));
const priorities = html.indexOf("What should we prioritize");
const walkthrough = html.indexOf("data-inspection-question");
const notes = html.indexOf("Additional priorities or access notes");
assert(priorities >= 0 && priorities < walkthrough && walkthrough < notes);
const question = html.slice(walkthrough, notes);
assert.match(html, /data-continue-contact disabled>Secure my booking/);
assert.equal(question.match(/type="radio" name="inspectionAvailable" value="(yes|no)" required/g)?.length, 2);
assert(!question.includes("checked"));
assert.match(question, /id="inspection-note" hidden/);
assert.match(question, /type="checkbox" data-inspection-acknowledge .*required disabled/);
assert.equal(question.match(/data-inspection-acknowledge/g)?.length, 1);
assert.match(question, /<label class="booking-inspection-ack">\s*<input[^>]*aria-describedby="inspection-terms"[^>]*>\s*<span>I understand that these terms apply to my booking\.<\/span>/);
assert.match(client, /inspectionAvailable: value\("inspectionAvailable"\)/);
assert.match(client, /inspectionAcknowledgment: state.inspectionAcknowledgment/);
for (const inspectionAvailable of ["yes", "no"]) {
  const text = inspectionNotice({ agreementVersion: AGREEMENT_VERSION, inspectionAvailable });
  const [instructions, resolution] = text.split("\n\n");
  assert.match(instructions, /within 24 hours of service completion/);
  assert.match(resolution, /No full or partial refunds will be issued.*unless required by applicable law/);
  const branch = question.split('data-inspection-answer="' + inspectionAvailable + '" hidden>')[1].split('</div>')[0];
  if (inspectionAvailable === "yes") {
    assert.match(branch, /Final Walkthrough Available/);
    assert.match(branch, /I understand that I or my designated representative should be available/);
    assert.match(branch, /I am encouraged to raise any cleaning concerns during the walkthrough/);
    assert.match(branch, /I understand that any additional concerns discovered afterward should be reported/);
  } else {
    assert.match(branch, /Final Walkthrough Unavailable/);
    assert.match(branch, /I understand that if neither I nor my designated representative is available for a final walkthrough, I should inspect the property and report any cleaning concerns/);
  }
  assert.match(branch, /<strong>within 24 hours of service completion<\/strong> so the company can arrange a complimentary reclean of any missed or inadequately cleaned areas within the original service scope as soon as possible/);
}
assert.match(question, /I acknowledge that complimentary recleaning is the primary resolution for service quality concerns\. No full or partial refunds will be issued for dissatisfaction with completed cleaning services unless required by applicable law\./);

// The scheduling step must never carry consent over from a different answer.
let answer = "", change, focused;
const note = { hidden: true };
const error = { hidden: true, dataset: {} };
const radio = { focus() { focused = this; } };
const checkbox = { checked: false, focus() { focused = this; } };
const secure = { disabled: true, setAttribute(name, value) { this[name] = value; } };
const extras = { disabled: false };
const branches = ["yes", "no"].map(inspectionAnswer => ({ dataset: { inspectionAnswer }, hidden: true }));
const fieldset = {
  querySelector: selector => ({ "#inspection-note": note, "[data-inspection-error]": error,
    "[data-inspection-acknowledge]": checkbox, input: radio })[selector],
  querySelectorAll: () => branches,
  addEventListener(type, fn) { assert.equal(type, "change"); change = fn; }
};
const state = { step: 3 };
const { validate, syncInspection, syncSecureBookingButton } = vm.runInNewContext(
  client.slice(client.indexOf("  const inspectionQuestion ="), client.indexOf("  const accountMode =")) +
    "\n({ validate: requireInspectionAnswer, syncInspection, syncSecureBookingButton })", {
      AGREEMENT_VERSION, form: { querySelector: selector => ({ "[data-inspection-question]": fieldset,
        "[data-continue-contact]": secure, "[data-update-repeat-extras]": extras })[selector] }, value: () => answer, state,
      goToStep(step) { state.step = step; }
    });
syncInspection();
assert(secure.disabled);
assert.equal(validate(), false);
assert(focused === radio && !error.hidden);
for (answer of ["no", "yes", "no"]) {
  change({ target: radio });
  assert(!note.hidden && !checkbox.checked && !checkbox.disabled);
  assert(secure.disabled);
  assert.deepEqual(branches.filter(p => !p.hidden).map(p => p.dataset.inspectionAnswer), [answer]);
  assert.equal(validate(), false);
  assert.equal(focused, checkbox);
  assert.match(error.textContent, /I understand that/);
  checkbox.checked = true;
  change({ target: checkbox });
  assert(validate() && error.hidden);
  assert(!secure.disabled);
  assert.equal(state.inspectionAcknowledgment.answer, answer);
  assert.equal(state.inspectionAcknowledgment.version, AGREEMENT_VERSION);
  extras.disabled = true;
  syncSecureBookingButton();
  assert(secure.disabled);
  checkbox.checked = false;
  change({ target: checkbox });
  extras.disabled = false;
  syncSecureBookingButton();
  assert(secure.disabled);
  checkbox.checked = true;
  change({ target: checkbox });
  assert(!secure.disabled);
}
state.step = 4;
state.inspectionAcknowledgment.version = PREVIOUS_VERSION;
syncInspection();
assert(secure.disabled && !checkbox.checked);
assert.equal(validate(), false);
assert.equal(state.step, 3);
checkbox.checked = false;
change({ target: checkbox });
assert.equal(state.inspectionAcknowledgment, null);
assert.equal(validate(), false);

function documents(estimate, version) {
  const booking = { id: "BK-TEST", client_name: "Test Customer", email: "test@example.test",
    service_label: "Deep Cleaning", schedule: "2030-09-17T12:00:00Z", estimate };
  const record = { quoteId: booking.id, customerName: booking.client_name, customerEmail: booking.email,
    service: booking.service_label, agreementVersion: version, paidAmount: "$50.00", totalAmount: "$200.00" };
  const sections = buildSections({ booking, record });
  const confirmation = Buffer.from(buildCustomerEmail({ booking, record }).raw, "base64url").toString();
  const reminder = buildReminderEmail(booking, "twenty_four_hours");
  return {
    rows: sections.find(section => section.title === "Final inspection")?.rows,
    copy: [confirmation, reminder.text, reminder.html],
    rescheduling: JSON.stringify(sections.find(section => section.title === "Rescheduling and cancellation policy"))
  };
}
for (const inspectionAvailable of ["yes", "no"]) {
  const { rows, copy, rescheduling } = documents({ agreementVersion: AGREEMENT_VERSION, inspectionAvailable });
  const earlier = documents({ agreementVersion: "2026-12-19-inspection-reclean-v2", inspectionAvailable });
  assert.deepEqual(earlier.rows, rows);
  assert.match(earlier.rescheduling, /included in the Service Agreement/);
  for (const message of earlier.copy) assert.match(message, /within 24 hours of service completion/);
  assert.deepEqual(rows[0], [QUESTION, inspectionAvailable === "yes" ? "Yes" : "No"]);
  assert.match(rescheduling, /included in the Service Agreement/);
  for (const message of [...copy, rows[1][1]]) {
    if (inspectionAvailable === "yes") {
      assert.match(message, /Please ensure that you or your designated representative/);
      assert.match(message, /Any additional concerns discovered afterward/);
      assert.doesNotMatch(message, /will not be available/);
    } else {
      assert.match(message, /will not be available for a final walkthrough/);
      assert.doesNotMatch(message, /Any additional concerns discovered afterward/);
    }
    assert.match(message, /within 24 hours of service completion/);
    assert.match(message, /No full or partial refunds will be issued/);
  }
  const original = documents({ agreementVersion: PREVIOUS_VERSION, inspectionAvailable });
  assert.match(original.rescheduling, /included in the Service Agreement/);
  for (const text of [...original.copy, original.rows[1][1]]) {
    assert.match(text, inspectionAvailable === "yes" ? /inspect the work with our team/ : /No refunds are issued for missed spots/);
    assert.doesNotMatch(text, /No full or partial refunds/);
  }
}
for (const legacy of [documents({}), documents({ agreementVersion: previous }, AGREEMENT_VERSION),
  documents({ agreementAcceptance: { version: previous }, agreementVersion: AGREEMENT_VERSION })]) {
  assert.equal(legacy.rows, undefined);
  for (const message of legacy.copy) assert.doesNotMatch(message, /Final inspection|missed spots/);
}
const custom = documents({}, AGREEMENT_VERSION);
assert.equal(custom.rows.length, 1, "Custom agreements must not invent a Yes or No response");
assert.match(custom.rows[0][1], /will not be available for a final walkthrough/);
assert.equal(custom.rows[0][1].split("Complimentary recleaning").length, 2);
console.log("Final inspection question, reporting instructions, emails, PDF rows and earlier agreement versions passed.");
