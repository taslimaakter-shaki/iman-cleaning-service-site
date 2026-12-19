const AGREEMENT_VERSION = "2026-12-18-inspection-reclean-v1";
const QUESTION = "Will someone be at the property to inspect the work before our team leaves?";
const PRESENT = "Please inspect the work with our team before we leave and point out any missed spots so we can correct them on site.";
const ABSENT = "If no one is there to inspect, please check the work and report any missed spots within 24 hours of service completion. Call 929-232-1930 or submit our service concern form. We’ll arrange a free re-clean of missed areas covered by your booking as soon as possible. No refunds are issued for missed spots unless required by law.";

function agreementVersion(estimate, record) {
  return estimate?.agreementAcceptance?.version || estimate?.agreementVersion || record?.agreementVersion || "";
}

function inspectionNotice(estimate, record) {
  if (agreementVersion(estimate, record) !== AGREEMENT_VERSION) return "";
  if (estimate?.inspectionAvailable === "yes") return PRESENT;
  if (estimate?.inspectionAvailable === "no") return ABSENT;
  return PRESENT + " " + ABSENT;
}

module.exports = { AGREEMENT_VERSION, QUESTION, agreementVersion, inspectionNotice };
