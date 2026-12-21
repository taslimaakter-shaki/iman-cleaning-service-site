const assert = require("node:assert/strict");
const { calculateResidentialUnitPrice, calculateResidentialQuoteBundle } = require("../api/booking/_shared");

function unit(petCount) {
  return {
    bedrooms: 1,
    fullBathrooms: 1,
    halfBathrooms: 0,
    hasLivingRoom: "no",
    hasDiningRoom: "no",
    hasPets: "yes",
    petCount,
    sheddingPetCount: petCount,
    petType: "cats",
    refrigerator: "no",
    oven: "no",
    cabinets: "no",
    additionalCleaning: "no",
    additionalRooms: 0
  };
}

function expectedFee(subtotalCents, petCount) {
  const beforeTax = Math.round(subtotalCents * (petCount > 2 ? 15 : petCount === 2 ? 10 : petCount === 1 ? 5 : 0) / 100);
  return { beforeTax, total: beforeTax + Math.round(beforeTax * .08875) };
}

for (const petCount of [1, 2, 3, 10, 20]) {
  const quote = calculateResidentialUnitPrice(unit(petCount), 0, "standard");
  const petItem = quote.addOns.find((item) => item.key === "pet_fee");
  const noPetUnit = { ...unit(petCount), hasPets: "no" };
  const plain = calculateResidentialQuoteBundle([noPetUnit], "standard");
  const fee = expectedFee(plain.subtotalCents, petCount);
  assert.equal(petItem.amount, fee.total / 100);
  assert.equal(petItem.preTaxAmount, fee.beforeTax / 100);
  assert.equal(petItem.label, "Pet fee");
  assert.doesNotMatch(JSON.stringify(petItem), /%|percent|minutes|hours/i);
  assert.match(petItem.description, /pet hair, dander/);

  // Hiding the item-specific duration must not change its fee or the overall labor allowance.
  const withoutPets = calculateResidentialUnitPrice({ ...unit(petCount), hasPets: "no" }, 0, "standard");
  assert.equal(quote.subtotalCents, withoutPets.subtotalCents + fee.total);
  assert.equal(quote.manHours, Math.ceil((quote.subtotal / 80) * 2) / 2);
  const both = calculateResidentialQuoteBundle([noPetUnit, noPetUnit], "standard");
  const propertyFee = expectedFee(both.subtotalCents, petCount);
  const bundle = calculateResidentialQuoteBundle([noPetUnit, noPetUnit], "standard", {
    propertyHasPets: "yes",
    propertyPetCount: petCount,
    propertySheddingPetCount: petCount,
    propertyPetType: "cats",
    petsSecured: "yes"
  });
  const propertyPetItems = bundle.units.flatMap((pricedUnit) => pricedUnit.addOns)
    .filter((item) => item.key === "property_pet_fee");
  assert.equal(propertyPetItems.length, 1);
  assert.equal(propertyPetItems[0].amount, propertyFee.total / 100);
  assert.equal(propertyPetItems[0].preTaxAmount, propertyFee.beforeTax / 100);
  assert.doesNotMatch(JSON.stringify(propertyPetItems), /%|percent|\$50/i);
  assert.equal(bundle.propertyPets.petCount, petCount);
  assert.equal(bundle.propertyPets.sheddingPetCount, petCount);
  assert.equal(bundle.propertyPets.fee, propertyFee.total / 100);
  assert.equal(bundle.priceCents, both.priceCents + propertyFee.total);
  assert.equal(bundle.subtotalCents, both.subtotalCents + propertyFee.beforeTax);
  assert.equal(bundle.units.reduce((sum, u) => sum + u.subtotalCents, 0), bundle.priceCents);
}

const moveBuildup = calculateResidentialQuoteBundle([{ ...unit(0), hasPets: "no" }], "move", {
  propertyHasPets: "no",
  previousPetBuildup: "yes"
});
const emptyMove = calculateResidentialQuoteBundle([{ ...unit(0), hasPets: "no" }], "move");
assert.equal(moveBuildup.propertyPets.fee, 0);
assert.equal(moveBuildup.priceCents, emptyMove.priceCents);
assert.equal(emptyMove.propertyPets.fee, 0);
assert.equal(moveBuildup.units[0].addOns.filter((item) => item.key === "property_pet_fee").length, 0);
assert.equal(calculateResidentialQuoteBundle([unit(0)], "move", { previousPetBuildup: "yes" }, moveBuildup).propertyPets.fee, 0);
assert.equal(calculateResidentialQuoteBundle([unit(0)], "move", { previousPetBuildup: "yes" }, { petPricingVersion: 2 }).propertyPets.fee,
  expectedFee(emptyMove.subtotalCents, 2).total / 100);

const mixed = { propertyHasPets: "yes", propertyPetCount: 4, propertyPetType: "other", propertyOtherPetType: "Dog and fish", petsSecured: "yes" };
const priceMixed = count => calculateResidentialQuoteBundle([unit(4)], "deep", { ...mixed, propertySheddingPetCount: count });
const noPets = calculateResidentialQuoteBundle([unit(4)], "deep");
for (const count of [0, "0", "1", 2, 3, 4]) {
  const pkg = priceMixed(count);
  assert.equal(pkg.propertyPets.petCount, 4);
  assert.equal(pkg.propertyPets.sheddingPetCount, Number(count));
  assert.equal(pkg.priceCents, noPets.priceCents + expectedFee(noPets.subtotalCents, Number(count)).total);
  assert.equal(pkg.units[0].addOns.some(item => item.key === "property_pet_fee"), Number(count) > 0);
}
for (const invalid of [undefined, null, "", "  ", false, [], [1], -1, 1.5, "cats", 5]) {
  assert.throws(() => priceMixed(invalid), error => error.statusCode === 400 && /shed/.test(error.message));
}
for (const type of ["cats", "dogs", "cats-and-dogs"]) {
  for (const stale of [undefined, "0", 1]) {
    const quote = calculateResidentialQuoteBundle([unit(4)], "deep", { ...mixed, propertyPetType: type, propertySheddingPetCount: stale });
    assert.equal(quote.propertyPets.sheddingPetCount, 4);
    assert.equal(quote.priceCents, priceMixed(4).priceCents);
    assert.equal(calculateResidentialUnitPrice({ ...unit(3), petType: type, sheddingPetCount: stale }).sheddingPetCount, 3);
  }
}
const otherPets = { ...unit(3), petType: "other", otherPetType: "Rabbit and fish" };
const noShed = calculateResidentialUnitPrice({ ...otherPets, sheddingPetCount: 0 });
assert.equal(noShed.addOns.some(item => item.key === "pet_fee"), false);
assert.equal(noShed.subtotalCents, calculateResidentialUnitPrice({ ...unit(3), hasPets: "no" }).subtotalCents);
assert.equal(calculateResidentialUnitPrice({ ...otherPets, sheddingPetCount: 1 }).subtotalCents, calculateResidentialUnitPrice(unit(1)).subtotalCents);

console.log("Pet cleaning time pricing tests passed.");

const { applyPromotion } = require("../api/booking/_promo");
const { applyArrivalDiscount } = require("../api/booking/_arrival-preference");
const { applyPackageDiscount, packageFingerprint } = require("../api/booking/_discount");
for (const count of [1, 2, 3, 10]) {
  const pkg = calculateResidentialQuoteBundle([{ ...unit(count), hasPets: "no" }], "standard", {
    propertyHasPets: "yes", propertyPetCount: count, propertySheddingPetCount: count, propertyPetType: "cats", petsSecured: "yes"
  });
  const plain = calculateResidentialQuoteBundle([{ ...unit(count), hasPets: "no" }], "standard", { propertyHasPets: "no" });
  const fee = expectedFee(plain.subtotalCents, count);
  assert.equal(pkg.priceCents - plain.priceCents, fee.total, "Pet fee includes tax exactly once");
  assert.equal(pkg.protectedPetFeeCents, fee.total);
  assert.equal(pkg.protectedPetSubtotalCents, fee.beforeTax);
  const promo = applyPromotion(pkg, { code: "TEST", label: "Test", percent: 10, eligibleServices: ["standard"] });
  const both = applyArrivalDiscount(promo, "any_day");
  const cleaningSubtotal = pkg.subtotalCents - pkg.protectedPetSubtotalCents;
  const discountedCleaning = cleaningSubtotal - Math.round(cleaningSubtotal * .10) - Math.round(cleaningSubtotal * .05);
  assert.equal(both.priceCents, discountedCleaning + Math.round(discountedCleaning * pkg.taxRate) + fee.total);
  assert.throws(() => applyPackageDiscount(pkg, { amountCents: pkg.priceCents - fee.total, label: "Too large", packageFingerprint: packageFingerprint(pkg) }), /pet fee/);
}
console.log("Tiered pet fee survives promo and arrival discounts; oversized manual discounts rejected.");

const { applyRecurringDiscount } = require("../api/booking/_recurring-discount");
const recurring = calculateResidentialQuoteBundle([{ ...unit(3), hasPets: "no" }], "recurring", { propertyHasPets: "yes", propertyPetCount: 3, propertySheddingPetCount: 1, propertyPetType: "other", propertyOtherPetType: "Rabbit and fish", petsSecured: "yes" });
assert.equal(applyRecurringDiscount(recurring, { percent: 20 }).priceCents, recurring.priceCents - Math.round((recurring.priceCents - recurring.protectedPetFeeCents) * .20));
const legacy = calculateResidentialQuoteBundle([{ ...unit(3), hasPets: "no" }], "standard", { propertyHasPets: "yes", propertyPetCount: 3, propertyPetType: "cats", petsSecured: "yes" }, {});
assert.equal(legacy.propertyPets.fee, 90);
assert.equal(legacy.protectedPetFeeCents, 0);

const { assertBookableService } = require("../api/booking/_service-policy");
const unsecured = { propertyHasPets: "yes", propertyPetCount: 1, propertySheddingPetCount: 0, propertyPetType: "dogs", petsSecured: "no" };
const petBlocked = error => error.statusCode === 400 && /safely secured/.test(error.message);
for (const service of ["deep", "recurring"]) {
  assert.throws(() => calculateResidentialQuoteBundle([{ ...unit(1), hasPets: "no" }], service, unsecured), petBlocked);
}
assert.throws(() => assertBookableService({ eligibility: unsecured }), petBlocked);
assert.throws(() => assertBookableService({ packageSnapshot: { propertyPets: { petsSecured: "no" } } }), petBlocked);
assert.doesNotThrow(() => assertBookableService({ eligibility: { ...unsecured, petsSecured: "yes" } }));
assert.doesNotThrow(() => assertBookableService({ eligibility: { propertyHasPets: "no" } }));
