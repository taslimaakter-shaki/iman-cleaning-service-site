const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { AGREEMENT_VERSION, PREVIOUS_VERSION, QUESTION, ORIGINAL_QUESTION, POLICY_VERSION, WALKTHROUGH_POLICY_VERSION, inspectionNotice } = require("../api/booking/_inspection-policy");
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
assert(!html.includes(QUESTION));
assert(!html.includes("inspectionAvailable") && !client.includes("inspectionAvailable"));
const priorities = html.indexOf("What areas should we prioritize");
const guarantee = html.indexOf("data-guarantee data-policy-version");
const notes = html.indexOf("Additional instructions");
assert(priorities >= 0 && priorities < guarantee && guarantee < notes);
const question = html.slice(guarantee, notes);
assert.match(html, /data-continue-contact disabled>Secure my booking/);
assert.doesNotMatch(question, /radio|walkthrough|checked/i);
assert.match(question, /type="checkbox" data-guarantee-acknowledge aria-describedby="guarantee-terms" required>/);
assert.equal(question.match(/data-guarantee-acknowledge/g)?.length, 1);
assert.match(question, /I have read and understand the 100% Satisfaction Guarantee\./);
assert.match(client, /inspectionAcknowledgment: state.inspectionAcknowledgment/);
assert.match(question, /within <strong>24 hours<\/strong> of service completion/);
assert.match(question, /complimentary reclean at no extra charge as soon as possible/);
assert.match(question, /We don’t issue full or partial refunds for dissatisfaction with completed cleaning services unless required by law/);
assert(question.includes('data-policy-version="' + POLICY_VERSION + '"'));
let change, focused;
const error = { hidden: true, dataset: {} };
const checkbox = {
  checked: false, focus() { focused = this; },
  addEventListener(type, fn) { assert.equal(type, "change"); change = fn; }
};
const secure = { disabled: true, setAttribute(name, value) { this[name] = value; } };
const extras = { disabled: false };
const count = {}, priorityError = {dataset:{}};
let changePriority;
const choices = Array.from({length:6}, () => ({checked:false,focus(){focused=this;}}));
const priorityQuestion = {
  querySelector: sel => sel === "#priority-count" ? count : priorityError,
  querySelectorAll: () => choices, addEventListener(type, fn){ changePriority=fn; }
};
const fieldset = {
  dataset: {policyVersion: POLICY_VERSION},
  querySelector: selector => ({ "[data-guarantee-error]": error, "[data-guarantee-acknowledge]": checkbox })[selector]
};
const state = { step: 3 };
const { validate, syncGuarantee, syncSecureBookingButton } = vm.runInNewContext(
  client.slice(client.indexOf("  const guarantee ="), client.indexOf("  const accountMode =")) +
    "\n({ validate: requireGuarantee, syncGuarantee, syncSecureBookingButton })", {
      AGREEMENT_VERSION, crmQuoteMode:false, form: { querySelector: selector => ({ "[data-guarantee]": fieldset,
        "[data-priority-question]":priorityQuestion, "[data-copy-preferences]":{ addEventListener(){} },
        "[data-continue-contact]": secure, "[data-update-repeat-extras]": extras })[selector] }, state,
      goToStep(step) { state.step = step; }
    });
syncGuarantee();
assert(secure.disabled);
assert.equal(validate(), false);
assert.equal(focused, checkbox);
assert.match(error.textContent, /acknowledge the satisfaction guarantee/);
checkbox.checked = true;
change();
assert(validate() && error.hidden && !secure.disabled);
assert(!Object.hasOwn(state.inspectionAcknowledgment, "answer"));
assert.equal(state.inspectionAcknowledgment.version, AGREEMENT_VERSION);
assert.equal(state.inspectionAcknowledgment.policyVersion, POLICY_VERSION);
assert(Number.isFinite(Date.parse(state.inspectionAcknowledgment.acknowledgedAt)));
extras.disabled = true;
syncSecureBookingButton();
assert(secure.disabled);
checkbox.checked = false;
change();
extras.disabled = false;
syncSecureBookingButton();
assert(secure.disabled && !validate());
checkbox.checked = true;
change();
assert(!secure.disabled);
assert.equal(count.textContent, "0 of 3 selected");
choices.slice(0,3).forEach(input => {input.checked=true;changePriority();});
assert.equal(count.textContent, "3 of 3 selected");
assert(choices.slice(3).every(input=>input.disabled) && !secure.disabled);
choices[4].checked=true;syncGuarantee();
assert(secure.disabled && !priorityError.hidden && !validate());
choices[4].checked=false;choices[0].checked=false;changePriority();
assert(choices.every(input=>!input.disabled) && !secure.disabled && priorityError.hidden);
state.inspectionAcknowledgment.policyVersion=WALKTHROUGH_POLICY_VERSION;syncGuarantee();
assert(secure.disabled && !checkbox.checked);
checkbox.checked=true;change({target:checkbox});
state.step = 4;
state.inspectionAcknowledgment.version = PREVIOUS_VERSION;
syncGuarantee();
assert(secure.disabled && !checkbox.checked);
assert.equal(validate(), false);
assert.equal(state.step, 3);
checkbox.checked = false;
change({ target: checkbox });
assert.equal(state.inspectionAcknowledgment, null);
assert.equal(validate(), false);

async function documents(estimate, version) {
  const booking = { id: "BK-TEST", client_name: "Test Customer", email: "test@example.test",
    service_label: "Deep Cleaning", schedule: "2030-09-17T12:00:00Z", estimate };
  const record = { quoteId: booking.id, customerName: booking.client_name, customerEmail: booking.email,
    service: booking.service_label, agreementVersion: version, paidAmount: "$50.00", totalAmount: "$200.00" };
  const sections = buildSections({ booking, record });
  const confirmation = Buffer.from((await buildCustomerEmail({ booking, record })).raw, "base64url").toString();
  const reminder = buildReminderEmail(booking, "twenty_four_hours");
  return {
    rows: sections.find(section => section.title === "Final inspection")?.rows,
    guaranteeRows: sections.find(section => section.title === "100% Satisfaction Guarantee")?.rows,
    copy: [confirmation, reminder.text, reminder.html],
    rescheduling: JSON.stringify(sections.find(section => section.title === "Rescheduling and cancellation policy"))
  };
}
(async () => {
for (const inspectionAvailable of ["yes", "no"]) {
  const { rows, copy, rescheduling } = await documents({ agreementVersion: AGREEMENT_VERSION, inspectionAvailable });
  const beforeDishwasherChange = await documents({ agreementVersion: "2026-12-19-service-agreement-v3", inspectionAvailable });
  assert.deepEqual(beforeDishwasherChange.rows, rows);
  assert.match(beforeDishwasherChange.rescheduling, /included in the Service Agreement/);
  const earlier = await documents({ agreementVersion: "2026-12-19-inspection-reclean-v2", inspectionAvailable });
  assert.deepEqual(earlier.rows, rows);
  assert.match(earlier.rescheduling, /included in the Service Agreement/);
  for (const message of earlier.copy) assert.match(message, /within 24 hours of service completion/);
  assert.deepEqual(rows[0], [ORIGINAL_QUESTION, inspectionAvailable === "yes" ? "Yes" : "No"]);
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
  const original = await documents({ agreementVersion: PREVIOUS_VERSION, inspectionAvailable });
  assert.match(original.rescheduling, /included in the Service Agreement/);
  for (const text of [...original.copy, original.rows[1][1]]) {
    assert.match(text, inspectionAvailable === "yes" ? /inspect the work with our team/ : /No refunds are issued for missed spots/);
    assert.doesNotMatch(text, /No full or partial refunds/);
  }
}
for (const legacy of [await documents({}), await documents({ agreementVersion: previous }, AGREEMENT_VERSION),
  await documents({ agreementAcceptance: { version: previous }, agreementVersion: AGREEMENT_VERSION })]) {
  assert.equal(legacy.rows, undefined);
  for (const message of legacy.copy) assert.doesNotMatch(message, /Final inspection|missed spots/);
}
const crm = read("crm.js");
const render = vm.runInNewContext(crm.slice(crm.indexOf("  function cleaningPreferencesMarkup("),
  crm.indexOf("  function detailMarkup(booking)"))+"\ncleaningPreferencesMarkup", {
  submittedDate:value=>value, escapeHtml:value=>String(value).replaceAll("<","&lt;")
});
const guaranteeAck = {version: AGREEMENT_VERSION, policyVersion: POLICY_VERSION, acknowledgedAt: "2026-12-19T17:35:00.000Z"};
const current = {cleaningPriorities:["Kitchen"], agreementAcceptance:{version:AGREEMENT_VERSION, inspectionAcknowledgment:guaranteeAck}};
const latest = await documents(current);
assert.equal(latest.rows, undefined);
assert.equal(latest.guaranteeRows.length, 1);
for (const text of [...latest.copy, latest.guaranteeRows[0][1]]) {
  assert.match(text, /within 24 hours of service completion/);
  assert.match(text, /complimentary reclean at no extra charge as soon as possible/);
  assert.match(text, /full or partial refunds/);
  assert.doesNotMatch(text, /final walkthrough|final inspection|not sure yet/i);
}
const summary = render({estimate:current});
for (const value of ["Kitchen", POLICY_VERSION, guaranteeAck.acknowledgedAt]) assert(summary.includes(value));
assert.doesNotMatch(summary, /walkthrough|not sure yet/i);

for (const [answer,label] of [["yes","Yes"],["no","No"],["unsure","I'm not sure yet"]]) {
  const ack = {answer, version: AGREEMENT_VERSION, policyVersion: WALKTHROUGH_POLICY_VERSION, acknowledgedAt: "2026-12-19T17:35:00.000Z"};
  const estimate = { inspectionAvailable:answer, cleaningPriorities:["Floors"], customerNotes:"<example>",
    agreementAcceptance:{version:AGREEMENT_VERSION, inspectionAcknowledgment:ack} };
  const {rows,copy}=await documents(estimate);
  assert.deepEqual(rows[0], [QUESTION, label]);
  assert.match(inspectionNotice(estimate), /within 24 hours/);
  for (const text of [...copy,rows[1][1]]) {
    assert.match(text,/within 24 hours of service completion/);
    assert.match(text,/No full or partial refunds/);
    if (answer==="unsure") assert.match(text,/If someone is available/);
  }
  const markup = render({estimate});
  for(const expected of ["Floors",ack.policyVersion,ack.acknowledgedAt,"&lt;example>"]) assert(markup.includes(expected));
  if (answer==="unsure") assert.match(markup,/Not sure yet/);
  assert.equal(render({estimate:{}}),"");
}
const custom = await documents({}, AGREEMENT_VERSION);
assert.equal(custom.rows.length, 1, "Custom agreements must not invent a Yes or No response");
assert.match(custom.rows[0][1], /will not be available for a final walkthrough/);
assert.equal(custom.rows[0][1].split("Complimentary recleaning").length, 2);
console.log("Guarantee checkbox, historical walkthrough answers, emails, PDF rows and earlier agreement versions passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
