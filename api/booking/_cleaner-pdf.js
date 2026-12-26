const { customerInformation, serviceSections, visitInstructions, renderBookingPdf } = require("./_confirmation-pdf");
const { unitsFor } = require("./_document-details");
const { confirmed } = require("./_added-services-model");
const { visitText, withoutContact } = require("./_staff-text");

// Start from the answers needed for the visit. The confirmation PDF also
// prints arbitrary future answer keys and policy sections, so never slice it.
const screening = new Set([
  "serviceIntent", "requestedService", "cleaningCategory", "propertyStatus", "propertyType",
  "serviceZip", "unitCount", "propertyOver2000", "squareFootage", "waterDamage", "recentRenovation",
  "excessiveBelongings", "utilitiesAvailable", "unsafeConditions", "clutter", "buildup", "grease", "dust",
  "hazards", "lastCleaned", "condition", "movingDirection", "emptyByService", "propertyHasPets",
  "propertyPetCount", "propertyPetType", "propertyOtherPetType", "propertySheddingPetCount",
  "petsSecured", "previousPetBuildup", "moldCleaningRequested", "constructionFinished",
  "contractorItemsRemoved", "roomConditionVersion", "houseFloorSelection"
]);
const rooms = new Set(["bedrooms", "fullBathrooms", "halfBathrooms", "kitchens", "livingRooms", "diningRooms", "additionalRooms"]);
const extraRooms = new Set(["office", "storage", "pet", "guest", "playroom", "denStudy", "other"]);
const kitchen = new Set(["refrigerator", "oven", "dishwasher", "smallAirFryer", "cabinets", "cabinetCount",
  "drawerCount", "cabinetsEmpty", "excludeKitchenItems", "excludeOven", "excludeRefrigerator", "excludeCabinets"]);
const unitDetails = new Set([
  ...rooms, ...kitchen, "hasLivingRoom", "hasDiningRoom", "kitchen", "livingDining", "hasPets",
  "petCount", "petType", "otherPetType", "sheddingPetCount", "refrigeratorCleaning", "ovenCleaning",
  "cabinetsDrawers", "additionalCleaning", "windowCleaning", "exteriorWindows", "movingKitchenPricingVersion",
  "clutter", "buildup", "grease", "dust", "condition", "moldBathrooms", "moldFullBathrooms", "moldHalfBathrooms",
  "moldKitchen", "moldKitchenCount", "moldBedrooms", "moldBedroomCount", "moldLivingRoom", "moldLivingRoomCount",
  "moldDiningRoomCount", "moldAdditionalRoomCount"
]);

function answers(source, keys) {
  return Object.fromEntries(Object.entries(source || {}).filter(([key, value]) =>
    keys.has(key) && ["string", "number", "boolean"].includes(typeof value)));
}

function visitUnit(unit) {
  const selected = answers(unit, unitDetails);
  for (const key of ["constructionAreas", "clutterAreas", "buildupAreas", "moldAreas", "additionalRoomTypes"]) {
    if (unit[key]) selected[key] = answers(unit[key], key === "additionalRoomTypes" ? extraRooms : rooms);
  }
  // The condition renderer reads only known room IDs and predefined levels.
  if (unit.roomConditions) selected.roomConditions = unit.roomConditions;
  if (Array.isArray(unit.movingKitchens)) selected.movingKitchens = unit.movingKitchens.map(item => answers(item, kitchen));
  return selected;
}

function cleanerSections(booking, schedule = booking.schedule, {includeContact = false} = {}) {
  const estimate = booking.estimate || {};
  const eligibility = answers(estimate.eligibility, screening);
  const floors = estimate.eligibility?.houseFloorSelection;
  if (Array.isArray(floors)) eligibility.houseFloorSelection = floors.filter(name => typeof name === "string");
  const arrival = estimate.arrivalPreference;
  const appointment = {
    ...booking, schedule,
    estimate: { arrivalPreference: arrival?.flexible && arrival.confirmationStatus !== "confirmed"
      ? { flexible: true, windowLabel: arrival.windowLabel || "Flexible" } : null }
  };
  const rows = customerInformation(appointment, { service: booking.service }, confirmed(booking).filter(o => o.kind !== "visit_revision"));
  // A legacy explicit customer note can be followed by an internal summary.
  const customerNotes = typeof estimate.customerNotes === "string" ? estimate.customerNotes :
    String(booking.notes || "").match(/(?:^|\s)Customer notes:[ \t]*([\s\S]*)/)?.[1]
      ?.split(/\n\s*(?:Property type|Service type|Package|Unit \d+|Maximum labor|Included service|PAID BOOKING CONFLICT|Internal notes):/i)[0] || "";
  const addons = Array.isArray(booking.addons) ? booking.addons.filter(item =>
    typeof item === "string" && !/[$%]|\b(?:price|fee|payment|discount|tax|refund|guarantee|reclean)\b/i.test(item)) : [];
  const scope = serviceSections({ service: booking.service, service_label: booking.service_label,
    estimate: { eligibility, units: unitsFor(estimate).map(visitUnit) } });
  for (const section of scope) {
    for (const row of section.rows) {
      if (row[0] === "Pets counted toward the pet fee") row[0] = "Shedding pets";
    }
  }
  const fields = new Set(["Customer","Service address","Service","Service date","Estimated arrival time"]);
  if (includeContact) { fields.add("Phone"); fields.add("Email"); }
  const sections = [
    { title: "Customer information", rows: rows.filter(([key,value]) => fields.has(key) && value) },
    ...scope,
    ...visitInstructions({ addons, estimate: { customerNotes } })
  ];
  const text = value => visitText(includeContact ? value : withoutContact(value));
  return sections.map(section => ({...section,
    title:text(section.title),
    rows:section.rows.map(([label,value]) => [text(label),text(value)])
  }));
}

function buildCleanerPdf(booking, schedule, options) {
  return renderBookingPdf(cleanerSections(booking, schedule, options), {
    title: "IMAN Cleaning Visit", subject: "Service details and customer instructions",
    heading: "Cleaning Visit", eyebrow: "IMAN STAFF DESK"
  });
}

module.exports = { cleanerSections, buildCleanerPdf, visitUnit };
