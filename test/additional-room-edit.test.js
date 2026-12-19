const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const model = require("../booking-conditions");
const { calculateResidentialQuoteBundle: quote } = require("../api/booking/_shared");

// Exercise the wizard's actual number field, Continue handler and draft sync.
const source = fs.readFileSync(require.resolve("../book-now.js"), "utf8");
function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const state = { currentUnitIndex: 0, unitDetails: [] };
const input = { removeAttribute() {}, focus() {} };
const status = {};
const controls = new Map();
function createElement() {
  return {
    append() {}, replaceChildren() { controls.clear(); }, querySelector() { return null; },
    setAttribute(key, label) { if (key === "aria-label") controls.set(label, this); },
    addEventListener(event, handler) { this[event] = handler; }
  };
}
let invalidated = false;
const fields = { requestedService: "deep", propertyType: "house", unitCount: "2" };
const wizard = vm.runInNewContext(`
  ${section("const emptyUnitDetails =", "const CLEANING_STAGES =")}
  ${section("const quoteUnitLabel =", "const setQuestionMeta =")}
  ${section("const enterQuoteDetailsAtStage =", "const enterQuoteDetails =")}
  ${section("const requireRoomConditions =", "const buildAnswerChoices =")}
  function next() {
    ${section("if (!conditionMode) {\n      const currentUnit =", 'if (value("hazards") === "mold" && value("moldCleaningRequested") === "yes")')}
  }
  ({ syncUnitCount, loadCurrentUnitDetails, next, requireRoomConditions, pricingDetailQuestions })
`, {
  state, status, value: name => fields[name], standardDetailNumberInput: input,
  crmQuoteMode: true, homeList: { hidden: true },
  window: { ImanMovingKitchens: require("../booking-moving-kitchens"), setTimeout() {} },
  form: { elements: { unitCount: {}, houseFloorSelection: { value: '["Basement","Second floor"]' } } },
  document: { createElement, querySelector: () => status }, setStatus: (_, message) => { status.message = message; },
  invalidateDownstreamAfterEdit() { invalidated = true; },
  conditionPicker: { kinds: () => [] }, conditionMode: false,
  goToStep() {}, closeQuoteContact() {}, closeQualificationComplete() {}, syncMobileQuestion() {},
  unitCountValue: null, unitCountLabel: null, unitPreview: null, unitCountIncrease: null, unitCountDecrease: null,
  unitDetailsKicker: null, unitDetailsTitle: null, unitDetailsCopy: null, eligibilityContinue: { style: {} }, standardDetailHelper: null,
  standardDetailQuestion: null, greasePhotoNote: null, standardDetailOptions: createElement(),
  standardDetailNumber: null, standardDetailNumberLabel: {}, wizardDialog: null
});

const unit = { bedrooms: 2, fullBathrooms: 0, halfBathrooms: 0, kitchens: 0, livingRooms: 0, diningRooms: 0,
  additionalRooms: "1", additionalRoomTypes: { office: 1 }, propertyHasPets: "no",
  roomConditions: { "bedrooms:1": { clutter: "low", dust: "heavy" }, "bedrooms:2": { clutter: "low", dust: "none" },
    "additionalRooms:1": { clutter: "low", dust: "none" } } };
const second = structuredClone(unit);
state.unitDetails = [unit, second];
const price = () => quote(state.unitDetails, "deep", { roomConditionVersion: model.VERSION, hazards: "none" }).priceCents;
const originalPrice = price();
const activeKey = () => wizard.pricingDetailQuestions(state.unitDetails[state.currentUnitIndex])[state.currentDetailQuestionIndex].key;
const countIndex = wizard.pricingDetailQuestions(unit).findIndex(q => q.key === "additionalRooms");
state.currentDetailQuestionIndex = countIndex;
wizard.loadCurrentUnitDetails();
input.value = "";
input.oninput();
assert.equal(unit.additionalRoomTypes.office, 1, "An intermediate blank must preserve the selection");
input.value = "0";
input.oninput();
wizard.next();
assert.equal(state.currentUnitIndex, 1);
assert.equal(activeKey(), "bedrooms");
assert.deepEqual(Object.keys(unit.additionalRoomTypes), []);
assert.equal(unit.roomConditions["additionalRooms:1"], undefined);
assert.equal(unit.roomConditions["bedrooms:1"].dust, "heavy");
assert.equal(second.additionalRoomTypes.office, 1);
assert.ok(price() < originalPrice);

// A draft from before the fix can already be at contact with a hidden office.
second.additionalRooms = 0;
second.constructionAreas = { additionalRooms: 1, bedrooms: 1 };
assert.throws(price, /Assign all additional rooms by type in Unit 2/);
wizard.syncUnitCount();
assert.deepEqual(second.constructionAreas, { bedrooms: 1 });
assert.equal(wizard.requireRoomConditions(), true);
assert.ok(price() < originalPrice);

// A positive mismatch must return to this floor, without guessing which room to remove.
second.additionalRooms = "1";
second.additionalRoomTypes = { office: 1, storage: 1 };
state.currentUnitIndex = 0;
assert.equal(wizard.requireRoomConditions(), false);
assert.equal(state.currentUnitIndex, 1);
assert.equal(activeKey(), "additionalRoomTypes");
assert.match(status.message, /Second floor.*Remove 1 room/);
wizard.loadCurrentUnitDetails();
assert.equal(controls.get("Add one Office").disabled, true);
controls.get("Remove one Office").click();
assert.equal(invalidated, true);
controls.get("Remove one Storage room").click();
wizard.next();
assert.equal(activeKey(), "additionalRoomTypes");
assert.match(status.message, /Assign 1 room/);
controls.get("Add one Storage room").click();
wizard.next();
assert.equal(activeKey(), "propertyHasPets");
assert.equal(wizard.requireRoomConditions(), true);

// Continue must also honor the final field value if a device skipped the input event.
state.currentDetailQuestionIndex = countIndex;
wizard.loadCurrentUnitDetails();
input.value = "0";
wizard.next();
assert.equal(activeKey(), "propertyHasPets");
assert.deepEqual(Object.keys(second.additionalRoomTypes), []);
state.currentDetailQuestionIndex = countIndex;
input.value = "1";
wizard.next();
assert.equal(activeKey(), "additionalRoomTypes");
console.log("Additional room edits, draft recovery, multi-floor validation and quote pricing passed.");
