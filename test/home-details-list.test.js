const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const kitchens = require("../booking-moving-kitchens");

const source = fs.readFileSync(require.resolve("../book-now.js"), "utf8");
const section = (start, end) => {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
};
const fields = { requestedService: "deep" };
const state = { currentUnitIndex: 0, unitDetails: [] };
const roomButtons = new Map();
const { emptyUnitDetails, homeDetailsPage, setDetailNumber, renderDetailOptions, pricingDetailQuestions } = vm.runInNewContext([
  section("const emptyUnitDetails =", "const CLEANING_STAGES ="),
  section("const selectedUnitCount =", "const syncUnitCount ="),
  section("const setDetailNumber =", "const buildHomeNumber ="),
  "({ emptyUnitDetails, homeDetailsPage, setDetailNumber, renderDetailOptions, pricingDetailQuestions })"
].join("\n"), {
  Option: function(label, value) { Object.assign(this, { label, value }); }, invalidateDownstreamAfterEdit() {},
  state, crmQuoteMode: false, window: { ImanMovingKitchens: kitchens },
  document: { querySelector() {}, createElement: tag => ({
    dataset: {}, append() {}, setAttribute(key, text) {
      if (tag === "button" && key === "aria-label") roomButtons.set(text, this);
    },
    addEventListener(event, handler) { this[event] = handler; }
  }) },
  createConditionPhotoChoice: button => button, setStatus() {},
  value: name => name === "unitCount" ? state.unitDetails.length : fields[name]
});

const last = (key, unitIndex = 0, kitchenIndex) => {
  const { rows, ready } = homeDetailsPage();
  assert.ok(!ready, "Unanswered questions must block Continue");
  const row = rows.at(-1);
  assert.equal(row.unitIndex, unitIndex);
  assert.equal(row.question.key, key);
  assert.equal(row.question.kitchenIndex, kitchenIndex);
  return row;
};
const answer = (key, value, ...indexes) => {
  const { unit, question } = last(key, ...indexes);
  if (question.type === "number") setDetailNumber(unit, question, value);
  else kitchens.setAnswer(unit, question, value);
};

const unit = emptyUnitDetails();
state.unitDetails = [unit];
assert.equal(homeDetailsPage().rows.length, 1);
// Exercise the quantity controls using the same answers the quote renderer reads.
const buildHomeNumber = vm.runInNewContext(section("const buildHomeNumber =", "const buildHomeRow =") + "\nbuildHomeNumber", {
  setDetailNumber, window: { ImanMovingKitchens: kitchens },
  document: { createElement: () => ({
    setAttribute(name, value) { this[name] = value; },
    addEventListener(name, listener) { this[name] = listener; },
    get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
  }) }
});
const quantity = entry => {
  const controls = { append(...children) { this.children = children; } };
  buildHomeNumber(entry, controls, () => {});
  return controls.children;
};
const [less, input, more] = quantity(last("bedrooms"));
assert.equal(input.value, "");
assert.equal(less.textContent, "None");
less.click();
assert.equal(input.value, "0");
assert.equal(less.disabled, true);
last("fullBathrooms");
more.click();
assert.equal(less.textContent, "−");
assert.equal(less.disabled, false);
assert.equal(unit.bedrooms, "1");
input.value = "20";
input.input();
assert.equal(more.disabled, true);
less.click();
assert.equal(unit.bedrooms, "19");
assert.equal(more.disabled, false);
assert.equal(quantity(homeDetailsPage().rows[0])[1].value, "19");
input.value = "";
input.change();
assert.equal(less.textContent, "None");
last("bedrooms");
for (const bad of ["", "21", "0.5", "-1"]) {
  answer("bedrooms", bad);
  last("bedrooms");
}
answer("bedrooms", "2");
answer("fullBathrooms", "1");
answer("halfBathrooms", "0");
answer("kitchens", "1");
last("livingRooms");
assert.equal(homeDetailsPage().rows.filter(row => row.question.key === "kitchenAddOns").length, 1);
for (const key of ["dishwasher", "smallAirFryer", "cabinets", "refrigerator", "oven"]) {
  assert.equal(unit[key], "no", "Extras are optional by default");
  assert.ok(!homeDetailsPage().rows.some(row => row.question.key === key));
}
unit.dishwasher = "pending";
last("kitchenAddOns");
unit.dishwasher = "not-empty";
unit.refrigerator = "pending";
last("kitchenAddOns");
unit.refrigerator = "empty";
unit.smallAirFryer = "yes";
unit.cabinets = "yes";
last("kitchenAddOns");
unit.cabinetsEmpty = "yes";
for (const [doors, drawers] of [["", "0"], ["0","0"], ["1", ""], ["12","101"], ["4.5","2"]]) {
  Object.assign(unit, { cabinetCount: doors, drawerCount: drawers });
  last("kitchenAddOns");
}
Object.assign(unit, { cabinetCount: "12", drawerCount: "0" });
answer("livingRooms", "1");
answer("livingDining", "combined");
// Choose rooms through the actual Yes/No and per-type button handlers.
const roomControls = (key, unitIndex = 0) => {
  const entry = homeDetailsPage().rows.find(row => row.unitIndex === unitIndex && row.question.key === key);
  const container = {
    setAttribute() {}, replaceChildren() { roomButtons.clear(); },
    append(button) {
      if (button.dataset.standardDetailAnswer) roomButtons.set(button.dataset.standardDetailAnswer, button);
    }
  };
  renderDetailOptions(entry.unit, entry.question, container, () => {});
  return roomButtons;
};
const chooseRooms = (choice, index) => roomControls("hasAdditionalRooms", index).get(choice).click();
const adjustRoom = label => roomControls("additionalRoomTypes").get(label).click();
assert.equal(last("hasAdditionalRooms").answer, undefined);
chooseRooms("yes");
assert.equal(last("additionalRoomTypes").question.roomTypes.length, 7);
adjustRoom("Add one Office");
adjustRoom("Add one Playroom");
assert.equal(unit.additionalRooms, "2");
assert.equal(homeDetailsPage().ready, true);
delete unit.hasAdditionalRooms; // Resume a legacy quote with two rooms.
assert.equal(homeDetailsPage().ready, true);
assert.equal(unit.hasAdditionalRooms, "yes");
adjustRoom("Remove one Office");
adjustRoom("Remove one Playroom");
last("additionalRoomTypes");
assert.equal(unit.additionalRooms, "0");
for (let i = 0; i < 30; i++) adjustRoom("Add one Office");
assert.equal(roomControls("additionalRoomTypes").get("Add one Storage room").disabled, true);
unit.roomConditions = { "bedrooms:1": { dust: "none" }, "additionalRooms:1": { dust: "heavy" } };
unit.constructionAreas = { additionalRooms: 1 };
chooseRooms("no");
assert.equal(unit.additionalRooms, "0");
assert.deepEqual(Object.keys(unit.additionalRoomTypes), []);
assert.deepEqual(Object.keys(unit.roomConditions), ["bedrooms:1"]);
assert.deepEqual(unit.constructionAreas, {});
delete unit.hasAdditionalRooms;
assert.equal(homeDetailsPage().ready, true);
assert.equal(unit.hasAdditionalRooms, "no");
assert.ok(!homeDetailsPage().rows.some(row => row.question.key === "additionalRoomTypes"));
setDetailNumber(unit, { key: "kitchens" }, "0");
assert.equal(unit.dishwasher, undefined);
assert.equal(unit.cabinetCount, "");
assert.equal(homeDetailsPage().ready, true);
assert.ok(!homeDetailsPage().rows.some(({ question }) => question.key === "kitchenAddOns"));

fields.requestedService = "post";
last("constructionAreas");
unit.constructionAreas = { bedrooms: 2 };
assert.equal(homeDetailsPage().ready, true);
setDetailNumber(unit, { key: "bedrooms" }, "1");
assert.equal(homeDetailsPage().ready, true);
assert.equal(unit.constructionAreas.bedrooms, 1);
setDetailNumber(unit, { key: "bedrooms" }, "0");
last("constructionAreas");
assert.ok(!unit.constructionAreas.bedrooms);
unit.constructionAreas = { livingRooms: 1, diningRooms: 1 };
assert.equal(homeDetailsPage().ready, true);
setDetailNumber(unit, { key: "livingRooms" }, "0");
assert.match(homeDetailsPage().error, /at least one room/);

// A floor with no dust is allowed when a different floor has affected rooms.
const second = emptyUnitDetails();
state.unitDetails.push(second);
answer("bedrooms", "1", 1);
answer("fullBathrooms", "0", 1);
answer("halfBathrooms", "0", 1);
answer("kitchens", "0", 1);
answer("livingRooms", "0", 1);
chooseRooms("no", 1);
last("constructionAreas", 1);
unit.constructionAreas = { fullBathrooms: 1 };
assert.equal(homeDetailsPage().ready, true);

// Editing a prior floor hides later answers until its new requirements are met.
fields.requestedService = "move";
setDetailNumber(unit, { key: "kitchens" }, "2");
answer("excludeKitchenItems", "no", 0, 0);
answer("cabinetCount", "22", 0, 0);
answer("drawerCount", "0", 0, 0);
unit.movingKitchens[0].dishwasher = "pending";
last("kitchenAddOns", 0, 0);
unit.movingKitchens[0].dishwasher = "not-empty";
answer("excludeKitchenItems", "yes", 0, 1);
for (const key of ["excludeOven", "excludeRefrigerator", "excludeCabinets"]) answer(key, "yes", 0, 1);
unit.movingKitchens[1].smallAirFryer = "yes";
assert.equal(homeDetailsPage().ready, true);
assert.equal(homeDetailsPage().rows.filter(row => row.question.key === "kitchenAddOns").length, 2);
assert.equal(unit.movingKitchens[0].dishwasher, "not-empty");
assert.equal(unit.movingKitchens[1].dishwasher, "no");
assert.equal(unit.movingKitchens[0].cabinetCount, "22");
assert.equal(unit.movingKitchens[1].cabinetCount, "");
setDetailNumber(unit, { key: "kitchens" }, "0");
assert.equal(unit.movingKitchens.length, 0);

fields.requestedService = "recurring";
state.unitDetails = JSON.parse(JSON.stringify(state.unitDetails));
assert.equal(homeDetailsPage().ready, true);
state.unitDetails[0].halfBathrooms = "";
last("halfBathrooms");
answer("halfBathrooms", "1");
assert.equal(homeDetailsPage().ready, true);
assert.ok(!homeDetailsPage().rows.some(({ question }) => question.key === "propertyHasPets"));
// The property-wide safety check must precede pet counts, even on multi-floor quotes.
for (const service of ["deep", "move", "post", "recurring"]) {
  const details = { ...emptyUnitDetails(), propertyHasPets: "yes" };
  const keys = index => Array.from(pricingDetailQuestions(details, service, index), question => question.key);
  assert.ok(!keys(0).includes("petsSecured"));
  const questions = keys(1);
  assert.deepEqual(questions.slice(questions.indexOf("propertyHasPets")), [
    "propertyHasPets", "petsSecured", "propertyPetCount", "propertyPetType"
  ]);
  const question = key => pricingDetailQuestions(details, service, 1).find(q => q.key === key);
  setDetailNumber(details, question("propertyPetCount"), "1");
  assert.deepEqual(Array.from(question("propertyPetType").options, o => o.label), ["Cats", "Dogs", "Cats and Dogs", "Other"]);
  const render = key => {
    const options = [];
    renderDetailOptions(details, question(key), { append(button) { options.push(button); }, replaceChildren() {}, setAttribute() {} }, () => {});
    return options;
  };
  const choose = (key, value) => render(key).find(button => button.dataset.standardDetailAnswer === value).click();
  for (const type of ["cats", "dogs", "cats-and-dogs"]) {
    choose("propertyPetType", type);
    assert.equal(details.propertySheddingPetCount, "1");
    assert.ok(!keys(1).includes("propertySheddingPetCount"));
    setDetailNumber(details, question("propertyPetCount"), "2");
    assert.equal(details.propertySheddingPetCount, "2");
    setDetailNumber(details, question("propertyPetCount"), "1");
  }
  choose("propertyPetType", "other");
  assert.equal(details.propertySheddingPetCount, "");
  assert.deepEqual(keys(1).slice(-2), ["propertyPetType", "propertySheddingPetCount"]);
  assert.equal(question("propertySheddingPetCount").question, "Does it shed hair?");
  assert.deepEqual(Array.from(question("propertySheddingPetCount").options, o => o.label), ["Yes", "No"]);
  choose("propertySheddingPetCount", "0");
  assert.equal(details.propertySheddingPetCount, "0");
  setDetailNumber(details, question("propertyPetCount"), "3");
  assert.equal(details.propertySheddingPetCount, "");
  assert.equal(question("propertySheddingPetCount").question, "Do they shed hair?");
  choose("propertySheddingPetCount", "3");
  assert.equal(details.propertySheddingPetCount, "3");
  const partial = render("propertySheddingPetCount").at(-1);
  partial.value = "1";
  partial.change();
  assert.equal(details.propertySheddingPetCount, "1");
  choose("propertyPetType", "dogs");
  assert.equal(details.propertySheddingPetCount, "3");
  assert.ok(!keys(1).includes("propertySheddingPetCount"));
  choose("propertyHasPets", "no");
  assert.equal(details.propertySheddingPetCount, "");
  assert.ok(!keys(1).includes("propertySheddingPetCount"));
  assert.ok(!keys(1).includes("petsSecured"));
}
console.log("Home details progression, edits, room limits, drafts and multi-floor service branches passed.");
