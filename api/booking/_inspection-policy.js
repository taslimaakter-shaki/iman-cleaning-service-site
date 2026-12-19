const AGREEMENT_VERSION = "2026-12-19-service-agreement-v3";
const WALKTHROUGH_VERSION = "2026-12-19-inspection-reclean-v2";
const PREVIOUS_VERSION = "2026-12-18-inspection-reclean-v1";
const INSPECTION_VERSIONS = [AGREEMENT_VERSION, WALKTHROUGH_VERSION, PREVIOUS_VERSION];
const QUESTION = "Will someone be at the property to inspect the work before our team leaves?";
const PRESENT = "Please ensure that you or your designated representative is available for a final walkthrough before our team leaves. We encourage you to raise any cleaning concerns during the walkthrough so our team can address them immediately. Any additional concerns discovered afterward should be reported within 24 hours of service completion so we can arrange a complimentary reclean of any missed or inadequately cleaned areas within the original service scope as soon as possible.";
const ABSENT = "If you or your designated representative will not be available for a final walkthrough, please inspect the property and report any cleaning concerns within 24 hours of service completion so we can arrange a complimentary reclean of any missed or inadequately cleaned areas within the original service scope as soon as possible.";
const RESOLUTION = "Complimentary recleaning is our primary resolution for service quality concerns. No full or partial refunds will be issued for dissatisfaction with completed cleaning services unless required by applicable law.";
const PREVIOUS_PRESENT = "Please inspect the work with our team before we leave and point out any missed spots so we can correct them on site.";
const PREVIOUS_ABSENT = "If no one is there to inspect, please check the work and report any missed spots within 24 hours of service completion. Call 929-232-1930 or submit our service concern form. We’ll arrange a free re-clean of missed areas covered by your booking as soon as possible. No refunds are issued for missed spots unless required by law.";

function agreementVersion(estimate, record) {
  return estimate?.agreementAcceptance?.version || estimate?.agreementVersion || record?.agreementVersion || "";
}

function inspectionNotice(estimate, record) {
  const version = agreementVersion(estimate, record);
  const answer = estimate?.inspectionAvailable;
  if (version === PREVIOUS_VERSION) {
    if (answer === "yes") return PREVIOUS_PRESENT;
    if (answer === "no") return PREVIOUS_ABSENT;
    return PREVIOUS_PRESENT + " " + PREVIOUS_ABSENT;
  }
  if (!INSPECTION_VERSIONS.includes(version)) return "";
  const instructions = answer === "yes" ? [PRESENT] : answer === "no" ? [ABSENT] : [PRESENT, ABSENT];
  return [...instructions, RESOLUTION].join("\n\n");
}

module.exports = { AGREEMENT_VERSION, PREVIOUS_VERSION, INSPECTION_VERSIONS, QUESTION, agreementVersion, inspectionNotice };
