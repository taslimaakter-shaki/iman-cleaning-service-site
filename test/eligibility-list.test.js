const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("book-now.html", "utf8");
const source = fs.readFileSync("book-now.js", "utf8");
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const list = html.match(/<ol class="booking-eligibility-list"[^>]*>([\s\S]*?)<\/ol>/)[1];
const names = Array.from(list.matchAll(/<select name="(\w+)" required>/g), match => match[1]);
assert.deepEqual(names, ["waterDamage", "utilitiesAvailable", "unsafeConditions", "hazards", "moldCleaningRequested"]);
assert.equal((html.match(/data-check-eligibility\b/g) || []).length, 1);
assert.doesNotMatch(html, /data-qualification-complete/);

const answers = {};
const questions = ["cleaningCategory", ...names].map(name => ({
  name,
  get value() { return answers[name] || ""; },
  hasAttribute: attr => attr === "data-mold-cleaning-question" && name === "moldCleaningRequested",
  scrollIntoView() {}
}));
const noop = () => {};
const events = [];
const context = vm.createContext({
  mobileQuestionIndex: 0, allMobileQuestions: questions, questionControl: question => question,
  value: name => answers[name], eligibilityFromForm: () => answers,
  questionFocusTarget: () => null, wizardDialog: null, document: { querySelector: noop },
  syncMobileQuestion: noop, syncEligibilityFeedback: noop, persistBookingDraft: noop, setStatus: noop,
  showQualificationRedirect: reason => events.push(reason),
  showQualificationComplete: () => events.push("service")
});
const run = code => vm.runInContext(code, context);
run([
  section("  const qualificationRedirects =", "  const preset ="),
  section("  const mobileQuestions =", "  const guarantee ="),
  section("  const eligibilityPageState =", "  const syncMobileQuestion ="),
  section("  const qualificationReasonFromAnswers =", "  const syncEligibilityFeedback ="),
  section("  const showEligibilityPage =", "  const recommend =")
].join("\n"));
const check = (visible, blocked) => {
  const state = run("eligibilityPageState(mobileQuestions())");
  assert.deepEqual(Array.from(state.visibleQuestions, question => question.name), visible);
  assert.equal(state.blockedAt?.name, blocked);
};
const submit = () => run("submitEligibilityPage()");

check(["cleaningCategory"], "cleaningCategory");
answers.cleaningCategory = "commercial";
submit();
assert.equal(events.pop(), "commercial_service");
answers.cleaningCategory = "residential";
submit();
const eligible = { waterDamage: "no", utilitiesAvailable: "yes", unsafeConditions: "no", hazards: "none" };
for (const [name, answer] of Object.entries(eligible)) {
  check(names.slice(0, names.indexOf(name) + 1), name);
  submit();
  assert.deepEqual(events, [], "An incomplete list must never advance.");
  answers[name] = answer;
}
check(names.slice(0, 4));
submit();
assert.deepEqual(events, ["service"]);

// An edit must block progression immediately, even with later answers saved.
for (const [name, value] of [
  ["waterDamage", "yes"], ["utilitiesAvailable", "no"], ["unsafeConditions", "yes"],
  ["hazards", "pests"], ["hazards", "waste"]
]) {
  answers[name] = value;
  check(names.slice(0, names.indexOf(name) + 1), name);
  submit();
  assert.deepEqual(events, ["service"]);
  answers[name] = eligible[name];
  check(names.slice(0, 4));
}
answers.hazards = "mold";
check(names, "moldCleaningRequested");
answers.moldCleaningRequested = "no";
check(names);
console.log("Residential eligibility reveals each question in order and advances once.");
