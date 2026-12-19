const { isStandaloneWindowService, unavailableMessage } = require("../../cloud-run/gemini-estimator/service-policy");

function isRetiredWindowQuote(record = {}) {
  const form = record.formFields || {};
  return [
    record.service, record.service_label, record.serviceLabel, record.serviceKey, record.pricingMode, record.packageId,
    ...(Array.isArray(record.packageIds) ? record.packageIds : []),
    record.eligibility?.requestedService, record.eligibility?.cleaningCategory,
    record.estimate?.serviceKey, record.estimate?.eligibility?.requestedService, record.estimate?.pricingMode,
    record.packageSnapshot?.serviceKey, record.packageSnapshot?.id, record.packageSnapshot?.pricingMode,
    record.crmQuote?.fields?.service, form["Requested Service"], form["Service Type"],
    form.Service, form["Cleaning Service"], form.service, form["Service Category"]
  ].some(isStandaloneWindowService);
}

function assertPetSafety(answers) {
  if (answers?.petsSecured === "no") {
    throw Object.assign(new Error("We can’t clean your property unless all pets are safely secured away from the cleaning areas or kept off-site for the entire visit."), { statusCode: 400 });
  }
}

function assertServiceAvailable(record) {
  assertPetSafety(record?.eligibility);
  assertPetSafety(record?.packageSnapshot?.propertyPets);
  if (isRetiredWindowQuote(record)) {
    throw Object.assign(new Error(unavailableMessage), { statusCode: 410 });
  }
}

// Enforce retirement at public entry points without changing purchased bookings.
function assertBookableService(record = {}) {
  assertServiceAvailable(record);
  const identifiers = [record.service, record.serviceKey, record.pricingMode, record.eligibility?.requestedService,
    record.packageId, ...(Array.isArray(record.packageIds) ? record.packageIds : []),
    record.packageSnapshot?.serviceKey, record.packageSnapshot?.pricingMode, record.packageSnapshot?.id];
  if (identifiers.some(value => /^standard(?:$|__|_formula$|[ -]cleaning(?: service)?$)/i.test(String(value || "").trim()))) {
    throw Object.assign(new Error("This service is no longer available. Returning clients can select Recurring Cleaning after a completed, paid visit. For a first visit, choose another service."), { statusCode: 410 });
  }
}

module.exports = { assertPetSafety, isRetiredWindowQuote, assertServiceAvailable, assertBookableService };
