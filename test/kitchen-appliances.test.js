const assert = require("node:assert/strict");
const kitchen = require("../booking-moving-kitchens");
const { calculateResidentialQuoteBundle: quote } = require("../api/booking/_shared");
const { buildSections } = require("../api/booking/_confirmation-pdf");
const { pricingRows } = require("../api/booking/_payment-receipt-pdf");

const unit = {
  bedrooms: 0, fullBathrooms: 0, halfBathrooms: 0, kitchens: 1, livingRooms: 0, diningRooms: 0,
  additionalRooms: 0, refrigerator: "no", oven: "no", cabinets: "no",
  roomConditions: { "kitchens:1": { clutter: "low", dust: "none", grease: "heavy" } }
};
const both = { dishwasher: "empty", smallAirFryer: "yes" };
const eligibility = { roomConditionVersion: 6, requestedService: "deep" };
const deep = options => quote([{ ...unit, ...options }], "deep", eligibility);
const original = deep({});
assert.match(kitchen.applianceQuestions[0].options[0].label, /empty.*\$50/i);
assert.match(kitchen.applianceQuestions[0].options[1].label, /not empty.*\$65/i);
assert.match(kitchen.applianceQuestions[1].options[0].label, /\$35/);
for (const [answers, cents] of [
  [{ dishwasher: "no", smallAirFryer: "no" }, 0],
  [{ dishwasher: "empty" }, 5000],
  [{ dishwasher: "not-empty" }, 6500],
  [{ dishwasher: "not-empty", smallAirFryer: "yes" }, 10000],
  [{ smallAirFryer: "yes" }, 3500],
  [both, 8500]
]) {
  const pkg = deep({ ...answers, dishwasherPrice: 1, smallAirFryerPrice: 0 });
  assert.equal(pkg.priceCents, original.priceCents + cents);
  assert.equal(pkg.buildupAdjustment.amountCents, original.buildupAdjustment.amountCents);
  assert.equal(pkg.subtotalCents + pkg.taxCents, pkg.priceCents);
  assert.equal(quote(pkg.units, "deep", eligibility).priceCents, pkg.priceCents, "Repeat pricing charges once");
}
for (const dishwasher of ["yes", "pending", "full", true]) {
  assert.throws(() => deep({ dishwasher }), /empty or not empty for the dishwasher/);
}
assert.throws(() => deep({ smallAirFryer: "large" }), /small air fryer/);
const noKitchen = deep({ ...both, kitchens: 0, bedrooms: 1, roomConditions: { "bedrooms:1": { clutter: "low", dust: "none" } } });
assert.equal(noKitchen.units[0].addOns.length, 0);

const moveEligibility = { ...eligibility, requestedService: "move", movingDirection: "move-in", movingKitchenPricingVersion: 1 };
const excluded = { excludeKitchenItems: "yes", excludeRefrigerator: "yes", excludeOven: "yes", excludeCabinets: "yes" };
function move(first, second) {
  return quote([{ ...unit, ...both, kitchens: 2, movingKitchens: [{ ...excluded, ...first }, { ...excluded, ...second }],
    roomConditions: { "kitchens:1": { dust: "heavy", grease: "heavy" }, "kitchens:2": { dust: "none", grease: "some" } }
  }], "move", moveEligibility);
}
const moving = move({ dishwasher: "empty" }, { smallAirFryer: "yes" });
assert.equal(moving.priceCents - move({}, {}).priceCents, 8500);
const loaded = move({ dishwasher: "empty" }, { dishwasher: "not-empty" });
assert.equal(loaded.priceCents - move({}, {}).priceCents, 11500);
assert.equal(loaded.units[0].addOns.find(item => item.key === "dishwasher" && item.kitchenNumber === 2).amount, 65);
assert.deepEqual(moving.units[0].addOns.filter(item => item.kitchenNumber).map(item => item.label),
  ["Kitchen 1 — Inside dishwasher (empty)", "Kitchen 2 — Small air fryer"]);

for (const [pkg, options] of [[deep(both), eligibility], [moving, moveEligibility]]) {
  const booking = { service: pkg.serviceKey, estimate: { ...pkg, eligibility: options } };
  const sections = buildSections({ booking, record: {} });
  const text = JSON.stringify(sections);
  assert.match(text, /dishwasher must be empty before arrival/);
  assert.match(text, /Small air fryer/);
  const rows = pricingRows(booking, {});
  assert.equal(rows.filter(([label]) => label.includes("Inside dishwasher")).length, 1);
  assert.equal(rows.filter(([label]) => label.includes("Small air fryer")).length, 1);
  assert.equal(rows.reduce((total, [, amount]) => total + Math.round(Number(amount.slice(1)) * 100), 0), pkg.subtotalCents);
}
const occupied = deep({ dishwasher: "not-empty" });
const booking = { service: "deep", estimate: { ...occupied, eligibility } };
const confirmation = JSON.stringify(buildSections({ booking, record: {} }));
assert.match(confirmation, /dishwasher will not be empty/);
assert.doesNotMatch(confirmation, /dishwasher must be empty/);
assert.equal(pricingRows(booking, {}).filter(([label]) => label.includes("Inside dishwasher (not empty)")).length, 1);
console.log("Appliance extras passed for both dishwasher options, small air fryers, multiple kitchens, repeat pricing and documents.");
