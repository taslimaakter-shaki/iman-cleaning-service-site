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
const { emptyUnitDetails, homeDetailsPage, setDetailNumber } = vm.runInNewContext([
  section("const emptyUnitDetails =", "const CLEANING_STAGES ="),
  section("const selectedUnitCount =", "const syncUnitCount ="),
  section("const setDetailNumber =", "const renderDetailOptions ="),
  section("const homeDetailsPage =", "const buildHomeNumber ="),
  "({ emptyUnitDetails, homeDetailsPage, setDetailNumber })"
].join("\n"), {
  state, crmQuoteMode: false, window: { ImanMovingKitchens: kitchens },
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
answer("additionalRooms", "2");
last("additionalRoomTypes");
unit.additionalRoomTypes = { office: 1, playroom: 1 };
assert.equal(homeDetailsPage().ready, true);
setDetailNumber(unit, { key: "additionalRooms" }, "1");
assert.match(homeDetailsPage().error, /Remove 1 room/);
setDetailNumber(unit, { key: "additionalRooms" }, "0");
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
answer("additionalRooms", "0", 1);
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
console.log("Home details progression, edits, room limits, drafts and multi-floor service branches passed.");
