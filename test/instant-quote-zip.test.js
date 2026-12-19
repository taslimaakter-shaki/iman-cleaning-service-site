const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const serviceArea = require("../booking-service-area");

const source = fs.readFileSync(require.resolve("../book-now.js"), "utf8");
function section(from, to) {
  const start = source.indexOf(from);
  const end = source.indexOf(to, start + 1);
  assert.ok(start >= 0 && end > start, from);
  return source.slice(start, end);
}

// Exercise the booking page's handlers with local form controls and no external requests.
const noop = () => {};
const fields = (...names) => {
  const list = names.map(name => ({ name, type: "text", value: "" }));
  for (const field of list) list[field.name] = field;
  return list;
};
const form = { elements: fields("zip", "firstName", "lastName", "email", "phone"), querySelector: noop };
const zipGate = { hidden: true }, bookingWizard = { hidden: true };
const zipInput = { focus: noop, addEventListener: noop };
const submitEvent = { preventDefault: noop };
const zipForm = {
  setAttribute: noop, removeAttribute: noop,
  addEventListener(type, fn) { this[type] = fn; }
};
const quoteContactForm = {
  elements: fields("quoteFirstName", "quoteLastName", "quoteEmail", "quotePhone"),
  querySelectorAll: () => [],
  addEventListener(type, fn) { this[type] = fn; },
  requestSubmit() { this.pending = this.submit(submitEvent); }
};
let saved, submitted;
const state = { step: 1, offeredVisitSlots: [], unitDetails: [] };
const timers = new Set();
function flushTimers() {
  for (const fn of timers) {
    timers.delete(fn);
    fn();
  }
}
const context = vm.createContext({
  form, checkoutZip: form.elements.zip, zipGate, zipInput, zipForm, bookingWizard,
  quoteContactForm, quoteContactOverlay: { hidden: true }, quoteContactStatus: {}, quoteContactSubmit: {},
  zipStatus: { dataset: {}, replaceChildren: noop }, zipSuccess: { hidden: true }, zipSubmit: {},
  confirmedZip: {}, confirmedArea: {}, serviceZipNote: {}, wizardDialog: null,
  serviceArea, state, crmQuoteMode: false, organizationHoursInput: { value: "6", max: "23" },
  document: { body: { classList: { add: noop, remove: noop } }, querySelector: noop, createTextNode: x => x },
  window: {
    localStorage: { setItem: (_, data) => { saved = JSON.parse(data); } },
    setTimeout(fn) { timers.add(fn); return fn; }, clearTimeout: fn => timers.delete(fn),
    imanBookingDay: { splitVisitHours: noop, residentialDayReview: noop }
  },
  allMobileQuestions: [], syncAnswerChoices: noop, syncServiceChoice: noop, syncPropertyTypeChoice: noop,
  syncUnitCount: noop, syncMobileQuestion: noop, goToStep: noop, routeToResidentialReview: noop,
  suspendDraftSaving: false, draftSaveTimer: 0, setStatus: noop, track: noop,
  mobileQuestionIndex: 0, organizationMode: false, serviceChoiceMode: false, recurringDetailsMode: false,
  recurringPlanContext: null, recurringVerifiedOrder: "", recurringInitialAnswer: "", repeatBookingMode: false,
  serviceScreenMode: false, propertyTypeMode: false, unitCountMode: false, quoteDetailsMode: false, conditionMode: false,
  fetch: async (url, options) => {
    if (url === "/api/booking/availability") submitted = JSON.parse(options.body);
    return { ok: true, json: async () => ({}) };
  },
  sendSavedQuote: noop
});
const run = code => vm.runInContext(code, context);
run([
  section("  const BOOKING_DRAFT_KEY =", "  let instantQuoteStarted"),
  section("  const instantQuotePauseMessage =", "  const zipGate ="),
  section("  let zipSuccessTimer =", "  let closeQualificationRedirect"),
  section("  const openWizard =", "  const closeWizard ="),
  section("  const applyServiceZip =", "  const showBookedQuoteConfirmation ="),
  section('  zipInput?.addEventListener("input"', '  document.querySelector("[data-change-zip]")'),
  section("  const value = (name)", "  const serviceAddress ="),
  section("  const captureFields =", "  const mobileQuestions ="),
  section("  const isOrganizationPath =", "  const currentStageNumber ="),
  section("  const availabilityRequest =", "  const routeToResidentialReview ="),
  "const calculateAndShowQuote = availabilityRequest;",
  section("  const requireQuoteZip =", "  const minimumDialog ="),
  section("  const restoreBookingDraft =", "  const showResumeQuotePrompt =")
].join("\n"));

function submitZip(zip) {
  zipInput.value = zip;
  zipForm.submit(submitEvent);
  flushTimers();
}

(async () => {
  run("openZipGate(); persistBookingDraft()");
  flushTimers();
  assert.equal(saved, undefined, "The first tap on the ZIP prompt must not create a draft");
  submitZip("11421");
  assert.equal(saved.fields.zip, "11421");
  assert.equal(bookingWizard.hidden, false);

  const draft = {
    fields: { zip: "" }, quoteContactFields: { quoteEmail: "example@example.test" },
    state: { serviceKey: "hourly", pricingMode: "hourly_formula", eligibility: { serviceZip: "" }, unitDetails: [{ hours: 6 }] },
    view: { organizationMode: true }
  };
  context.draft = draft;
  saved = draft;
  run("hideWizard(); restoreBookingDraft(draft); persistBookingDraft()");
  flushTimers();
  assert.equal(saved, draft, "The recovery prompt must not overwrite the saved answers");
  for (const invalid of ["", "112", "11501", "10301", "10451"]) {
    submitZip(invalid);
    assert.equal(zipGate.hidden, false);
    assert.equal(bookingWizard.hidden, true);
    assert.equal(saved, draft);
  }
  submitZip("11201");
  assert.equal(bookingWizard.hidden, false);
  assert.equal(saved.fields.zip, "11201");
  assert.equal(saved.state.eligibility.serviceZip, "11201");
  assert.equal(saved.state.unitDetails[0].hours, 6);
  assert.equal(saved.quoteContactFields.quoteEmail, "example@example.test");

  context.validDraft = saved;
  run("hideWizard(); restoreBookingDraft(validDraft)");
  flushTimers();
  assert.equal(zipGate.hidden, true, "Valid drafts should skip the ZIP prompt");
  assert.equal(bookingWizard.hidden, false);

  context.validDraft.fields.zip = "";
  run("hideWizard(); restoreBookingDraft(validDraft)");
  flushTimers();
  assert.equal(zipGate.hidden, true, "Recover an existing valid eligibility ZIP without extra questions");
  assert.equal(form.elements.zip.value, "11201");

  form.elements.zip.value = "";
  await quoteContactForm.submit(submitEvent);
  assert.equal(zipGate.hidden, false);
  assert.equal(submitted, undefined, "Never request a price with a missing ZIP");
  submitZip("10001");
  await quoteContactForm.pending;
  assert.equal(submitted.serviceZip, "10001");
  assert.equal(submitted.eligibility.serviceZip, "10001");
  assert.equal(submitted.unitDetails[0].hours, 6);
  assert.equal(form.elements.email.value, "example@example.test");

  let resumed = 0;
  context.resume = () => { resumed += 1; };
  form.elements.zip.value = "11201";
  assert.equal(run("requireQuoteZip(resume)"), false, "Conflicting ZIPs require confirmation");
  submitZip("10451");
  assert.equal(resumed, 0);
  submitZip("11101");
  assert.equal(resumed, 1);
  assert.equal(run("requireQuoteZip(resume)"), true);
  run("hideWizard(); openZipGate()");
  submitZip("11421");
  assert.equal(resumed, 1, "Changing ZIP later cannot repeat an earlier action");
  console.log("Instant quote ZIP recovery passed for new drafts, resumed answers and contact submission.");
})().catch(error => { console.error(error); process.exitCode = 1; });
