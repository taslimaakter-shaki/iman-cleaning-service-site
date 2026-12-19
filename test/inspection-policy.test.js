const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { AGREEMENT_VERSION, QUESTION } = require("../api/booking/_inspection-policy");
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
assert.match(agreement, /17\. Final Inspection and Re-clean Policy/);
assert.match(agreement, /within 24 hours of service completion/);
assert.match(agreement, /No refunds are issued for missed\s+spots unless required by law/);
assert(html.includes(QUESTION));
const question = html.slice(html.indexOf("data-inspection-question"), html.indexOf("What should we prioritize"));
assert.equal(question.match(/type="radio" name="inspectionAvailable" value="(yes|no)" required/g)?.length, 2);
assert(!question.includes("checked"));
assert.match(question, /id="inspection-note" hidden/);
assert.match(question, /within 24 hours of service completion/);
assert.match(question, /No refunds are issued for missed spots unless required by law/);
assert.match(client, /inspectionAvailable: value\("inspectionAvailable"\)/);

// Run the form handlers to verify changing the answer clears the note or error.
let answer = "", change, focused = false;
const note = { hidden: true };
const error = { hidden: true, dataset: {} };
const fieldset = {
  querySelector: selector => ({ "#inspection-note": note, "[data-inspection-error]": error,
    input: { focus() { focused = true; } } })[selector],
  addEventListener(type, fn) { assert.equal(type, "change"); change = fn; }
};
const state = { step: 3 };
const validate = vm.runInNewContext(
  client.slice(client.indexOf("  const inspectionQuestion ="), client.indexOf("  const accountMode =")) +
    "\nrequireInspectionAnswer", {
      form: { querySelector: () => fieldset }, value: () => answer, state, goToStep(step) { state.step = step; }
    });
assert.equal(validate(), false);
assert(focused && !error.hidden);
answer = "no";
change();
assert(validate() && error.hidden && !note.hidden);
answer = "yes";
change();
assert(validate() && error.hidden && note.hidden);
state.step = 4;
answer = "";
assert.equal(validate(), false);
assert.equal(state.step, 3);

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
  assert.deepEqual(rows[0], [QUESTION, inspectionAvailable === "yes" ? "Yes" : "No"]);
  assert.match(rescheduling, /included in the Service Agreement/);
  for (const message of [...copy, rows[1][1]]) {
    if (inspectionAvailable === "yes") {
      assert.match(message, /inspect the work with our team/);
      assert.doesNotMatch(message, /report any missed spots/);
    } else {
      assert.match(message, /within 24 hours of service completion/);
      assert.match(message, /free re-clean.*as soon as possible/);
      assert.match(message, /No refunds are issued for missed spots unless required by law/);
    }
  }
}
for (const legacy of [documents({}), documents({ agreementVersion: previous }, AGREEMENT_VERSION),
  documents({ agreementAcceptance: { version: previous }, agreementVersion: AGREEMENT_VERSION })]) {
  assert.equal(legacy.rows, undefined);
  for (const message of legacy.copy) assert.doesNotMatch(message, /Final inspection|missed spots/);
}
const custom = documents({}, AGREEMENT_VERSION);
assert.equal(custom.rows.length, 1, "Custom agreements must not invent a Yes or No response");
assert.match(custom.rows[0][1], /If no one is there/);
console.log("Final inspection question, reporting instructions, emails, PDF rows and earlier agreement versions passed.");
