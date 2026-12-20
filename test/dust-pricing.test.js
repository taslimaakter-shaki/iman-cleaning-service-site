const assert = require("node:assert/strict");
const model = require("../booking-conditions");
const { calculateResidentialQuoteBundle: quote } = require("../api/booking/_shared");
const { pricingRows } = require("../api/booking/_payment-receipt-pdf");
const eligibility = { roomConditionVersion: 2, hazards: "none", clutter: "low", buildup: "none",
  constructionFinished: "yes", contractorItemsRemoved: "yes" };
function unit(overrides = {}) {
  const value = { bedrooms: 2, fullBathrooms: 1, halfBathrooms: 1, kitchens: 1, livingRooms: 1, diningRooms: 1,
    livingDining: "combined", additionalRooms: 1, additionalRoomTypes: { office: 1 },
    refrigerator: "no", oven: "no", cabinets: "no", constructionAreas: { bedrooms: 1 }, ...overrides };
  value.roomConditions = Object.fromEntries(model.roomsForUnit(value).map(room => [room.id,
    Object.fromEntries(Object.keys(model.definitions).filter(kind => model.applicable(room, kind, 2))
      .map(kind => [kind, kind === "clutter" ? "low" : "none"]))]));
  return value;
}
const base = unit();
const light = quote([base], "standard", eligibility);
const moderate = structuredClone(base);
for (const answer of Object.values(moderate.roomConditions)) if ("dust" in answer) answer.dust = "some";
const included = quote([moderate], "standard", eligibility);
assert.equal(included.priceCents, light.priceCents, "Light and Moderate dust have the same total");
assert.equal(included.manHours, light.manHours);
assert.equal(included.dustAdjustment.amount, 0);
assert.equal(included.units[0].addOns.filter(item => item.key === "dust_adjustment").length, 0);

const heavy = structuredClone(moderate);
heavy.roomConditions["bedrooms:1"].dust = "heavy";
heavy.roomConditions["additionalRooms:1"].dust = "heavy";
heavy.roomConditions["combinedLivingDining:1"].dust = "heavy";
const charged = quote([heavy], "standard", eligibility);
assert.equal(charged.dustAdjustment.amount, 72); // Bedroom $50 × .4 + Office $50 × .4 + combined $80 × .4.
assert.equal(charged.dustAdjustment.taxCents, 639);
assert.equal(charged.priceCents - light.priceCents, 7839);
assert.equal(charged.units[0].subtotalCents, charged.priceCents);
assert.deepEqual(charged.dustAdjustment.affectedAreas.map(area => [area.label, area.amount]),
  [["Bedroom 1", 20], ["Living & dining area", 32], ["Office", 20]]);
assert.equal(charged.buildupAdjustment.amount, 0, "Dry rooms never also receive a buildup fee");
assert.equal(model.roomsForUnit(heavy).some(room => ["livingRooms", "diningRooms"].includes(room.key)), false,
  "Combined living and dining is one selectable area, not two extra rooms");

const separate = unit({ livingDining: "separate" });
separate.roomConditions["livingRooms:1"].dust = "heavy";
separate.roomConditions["diningRooms:1"].dust = "some";
assert.equal(quote([separate], "standard", eligibility).dustAdjustment.amount, 20);
separate.roomConditions["diningRooms:1"].dust = "heavy";
assert.equal(quote([separate], "standard", eligibility).dustAdjustment.amount, 40);
const unequal = unit({ livingRooms: 2 });
unequal.roomConditions["combinedLivingDining:1"].dust = "heavy";
unequal.roomConditions["livingRooms:2"].dust = "heavy";
assert.equal(quote([unequal], "standard", eligibility).dustAdjustment.amount, 52);

for (const [service, roomRate, combinedRate] of [["standard", 50, 80], ["deep", 80, 100],
  ["move", 80, 100], ["recurring", 50, 80], ["post", 90, 100]]) {
  assert.equal(quote([heavy], service, eligibility).dustAdjustment.amount, (roomRate * 2 + combinedRate) * 0.4, service);
}
const wet = unit({ bedrooms: 0, additionalRooms: 0, additionalRoomTypes: {}, livingRooms: 0, diningRooms: 0, constructionAreas: {} });
wet.roomConditions["fullBathrooms:1"].buildup = "some";
wet.roomConditions["halfBathrooms:1"].buildup = "heavy";
wet.roomConditions["kitchens:1"].grease = "some";
const wetQuote = quote([wet], "standard", eligibility);
assert.equal(wetQuote.dustAdjustment.amount, 0);
assert.equal(wetQuote.buildupAdjustment.amount, 68); // Bathroom 25 + half 18 + grease 25.
assert.equal(model.roomsForUnit(wet).filter(room => model.applicable(room, "dust", 2)).length, 0);
const cluttered = structuredClone(heavy);
cluttered.roomConditions["bedrooms:1"].clutter = "heavy";
assert.equal(quote([cluttered], "standard", eligibility).dustAdjustment.amount, 72, "Dust uses the base room price without compounding clutter");

for (const value of [undefined, "", "invalid", null]) {
  const missing = structuredClone(base);
  missing.roomConditions["bedrooms:1"].dust = value;
  assert.throws(() => quote([missing], "standard", eligibility), error => error.statusCode === 400 && /dust & dirt/.test(error.message));
}
for (const [id, kind] of [["kitchens:1", "dust"], ["fullBathrooms:1", "dust"], ["halfBathrooms:1", "dust"],
  ["bedrooms:1", "buildup"], ["combinedLivingDining:1", "buildup"]]) {
  const invalid = structuredClone(base);
  invalid.roomConditions[id][kind] = "heavy";
  assert.throws(() => quote([invalid], "standard", eligibility), error => error.statusCode === 400);
}
const oldDraft = structuredClone(base);
delete oldDraft.roomConditions["bedrooms:1"].dust;
oldDraft.roomConditions["bedrooms:1"].buildup = "heavy";
oldDraft.roomConditions = model.reconcile(oldDraft);
assert.deepEqual(oldDraft.roomConditions["bedrooms:1"], { clutter: "low" }, "Old buildup answers must not silently become new dust charges");
assert.throws(() => quote([oldDraft], "standard", eligibility), /Choose dust & dirt/);
const relabeled = { ...heavy, livingDining: "separate" };
relabeled.roomConditions = model.reconcile(relabeled);
assert.equal(relabeled.roomConditions["combinedLivingDining:1"], undefined);
assert.deepEqual(relabeled.roomConditions["livingRooms:1"], {});
assert.deepEqual(relabeled.roomConditions["diningRooms:1"], {});

const multi = quote([heavy, heavy, heavy], "standard", eligibility);
assert.equal(multi.dustAdjustment.amount, 216);
assert.equal(multi.units.reduce((sum, item) => sum + item.subtotalCents, 0), multi.priceCents);
assert.equal(Math.round(multi.units.flatMap(item => item.addOns).filter(item => item.key === "dust_adjustment")
  .reduce((sum, item) => sum + item.taxAmount, 0) * 100), multi.dustAdjustment.taxCents);
const receipt = pricingRows({ estimate: { units: multi.units, dustAdjustment: multi.dustAdjustment } }, {});
const dustRows = receipt.filter(([label]) => label.includes("Heavy dust and dirt"));
assert.equal(dustRows.length, 9, "Receipt lists each affected room without duplicating unit or aggregate charges");
assert.equal(dustRows.reduce((sum, [, amount]) => sum + Math.round(Number(amount.slice(1)) * 100), 0), 21600);
assert.deepEqual(pricingRows({ estimate: { dustAdjustment: charged.dustAdjustment } }, {}), [["Heavy dust and dirt cleaning", "$72.00"]]);

// Retain the version-6 expectations for previously saved quotes.
const allRoomEligibility = { ...eligibility, roomConditionVersion: 6 };
const allRooms = structuredClone(base);
for (const room of model.roomsForUnit(allRooms)) {
  assert(model.applicable(room, "dust"));
  allRooms.roomConditions[room.id].dust = "none";
}
const lightTotal = quote([allRooms], "deep", allRoomEligibility).priceCents;
for (const id of ["kitchens:1", "fullBathrooms:1", "halfBathrooms:1"]) {
  const answers = allRooms.roomConditions[id];
  delete answers.dust;
  assert.throws(() => quote([allRooms], "deep", allRoomEligibility), /Choose dust & dirt/);
  answers.dust = "heavy";
}
const collected = quote([allRooms], "deep", allRoomEligibility);
assert.equal(collected.dustAdjustment.amountCents, 8800); // 40% of $80 + $60 + $80
assert.equal(collected.priceCents, lightTotal + collected.dustAdjustment.totalCents);
allRooms.roomConditions["kitchens:1"].grease = "some";
allRooms.roomConditions["fullBathrooms:1"].buildup = "heavy";
allRooms.roomConditions["halfBathrooms:1"].buildup = "some";
const stacked = quote([allRooms], "deep", allRoomEligibility);
assert.equal(stacked.dustAdjustment.amountCents, 8800);
assert.equal(stacked.buildupAdjustment.amountCents, 14200); // $64 grease + $48 full bath + $30 half bath
assert.equal(stacked.priceCents, lightTotal + stacked.dustAdjustment.totalCents + stacked.buildupAdjustment.totalCents);
assert.equal(stacked.units[0].subtotalCents, stacked.priceCents);
assert.equal(collected.units[0].roomConditions["kitchens:1"].dust, "heavy");
assert.equal(quote([base], "deep", { ...eligibility, roomConditionVersion: 5 }).priceCents, lightTotal);
const previous = quote([allRooms], "deep", { ...eligibility, roomConditionVersion: 7 });
assert.equal(previous.dustAdjustment.amountCents, 17600);
assert.equal(previous.buildupAdjustment.amountCents, 20800);
assert.equal(previous.priceCents, lightTotal + previous.dustAdjustment.totalCents + previous.buildupAdjustment.totalCents);
const current = quote([allRooms], "deep", { ...eligibility, roomConditionVersion: model.VERSION });
assert.equal(current.dustAdjustment.amountCents, 19200); // 80% of $100 + $80 + $60
assert.equal(current.buildupAdjustment.amountCents, 22800); // $100 grease + $80 full bath + $48 half bath
assert.equal(current.priceCents, lightTotal + 2000 + current.dustAdjustment.totalCents + current.buildupAdjustment.totalCents);
console.log("Dust pricing passed for current and saved quotes, room combinations, service rates, required answers and receipt allocation.");
