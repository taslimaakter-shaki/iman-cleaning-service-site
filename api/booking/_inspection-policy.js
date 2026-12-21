const AGREEMENT_VERSION = "2026-12-20-service-agreement-v5";
const WALKTHROUGH_VERSION = "2026-12-19-inspection-reclean-v2";
const PREVIOUS_VERSION = "2026-12-18-inspection-reclean-v1";
const INSPECTION_VERSIONS = [AGREEMENT_VERSION, "2026-12-19-service-agreement-v4", "2026-12-19-service-agreement-v3", WALKTHROUGH_VERSION, PREVIOUS_VERSION];
const WALKTHROUGH_POLICY_VERSION = "2026-12-19-walkthrough-v1";
const POLICY_VERSION = "2026-12-19-guarantee-v1";
const QUESTION = "Will you or a designated representative be available for a final walkthrough?";
const ORIGINAL_QUESTION = "Will someone be at the property to inspect the work before our team leaves?";
const STAFF_INSTRUCTIONS = {
  yes: "Final walkthrough: someone will be available. Walk through with them before leaving and address any concerns.",
  no: "Final walkthrough: nobody will be available. Complete the final check before leaving.",
  unsure: "Final walkthrough: not sure yet. Ask whether someone is available before leaving. If not, complete the final check."
};
const CUSTOMER_INSTRUCTIONS = {
  yes: "Please point out any concerns during the walkthrough so our team can address them before leaving.",
  no: "Please inspect the property promptly after the cleaning is completed.",
  unsure: "If someone is available, please walk through with our team before they leave. Otherwise, inspect the property promptly after cleaning."
};
const PRESENT = "Please ensure that you or your designated representative is available for a final walkthrough before our team leaves. We encourage you to raise any cleaning concerns during the walkthrough so our team can address them immediately. Any additional concerns discovered afterward should be reported within 24 hours of service completion so we can arrange a complimentary reclean of any missed or inadequately cleaned areas within the original service scope as soon as possible.";
const ABSENT = "If you or your designated representative will not be available for a final walkthrough, please inspect the property and report any cleaning concerns within 24 hours of service completion so we can arrange a complimentary reclean of any missed or inadequately cleaned areas within the original service scope as soon as possible.";
const RESOLUTION = "Complimentary recleaning is our primary resolution for service quality concerns. No full or partial refunds will be issued for dissatisfaction with completed cleaning services unless required by applicable law.";
const PREVIOUS_PRESENT = "Please inspect the work with our team before we leave and point out any missed spots so we can correct them on site.";
const PREVIOUS_ABSENT = "If no one is there to inspect, please check the work and report any missed spots within 24 hours of service completion. Call 929-232-1930 or submit our service concern form. We’ll arrange a free re-clean of missed areas covered by your booking as soon as possible. No refunds are issued for missed spots unless required by law.";

function agreementVersion(estimate, record) {
  return estimate?.agreementAcceptance?.version || estimate?.agreementVersion || record?.agreementVersion || "";
}

function guaranteeOnly(estimate) {
  return estimate?.agreementAcceptance?.inspectionAcknowledgment?.policyVersion === POLICY_VERSION;
}

function inspectionHeading(estimate) {
  return guaranteeOnly(estimate) ? "100% Satisfaction Guarantee" : "Final inspection";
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
  if (guaranteeOnly(estimate)) {
    return "If we miss an area within your booked service scope, please report it within 24 hours of service completion. We'll arrange a complimentary reclean at no extra charge as soon as possible.\n\nWe don't issue full or partial refunds for dissatisfaction with completed cleaning services unless required by law.";
  }
  if (estimate?.agreementAcceptance?.inspectionAcknowledgment?.policyVersion === WALKTHROUGH_POLICY_VERSION && Object.hasOwn(CUSTOMER_INSTRUCTIONS, answer)) {
    return [CUSTOMER_INSTRUCTIONS[answer], "Please report any missed or inadequately cleaned areas within 24 hours of service completion so we can arrange a complimentary reclean of areas within your booked service scope as soon as possible.", RESOLUTION].join("\n\n");
  }
  const instructions = answer === "yes" ? [PRESENT] : answer === "no" ? [ABSENT] : [PRESENT, ABSENT];
  return [...instructions, RESOLUTION].join("\n\n");
}

module.exports = { AGREEMENT_VERSION, PREVIOUS_VERSION, INSPECTION_VERSIONS, POLICY_VERSION,
  WALKTHROUGH_POLICY_VERSION, QUESTION, ORIGINAL_QUESTION, STAFF_INSTRUCTIONS, agreementVersion, guaranteeOnly, inspectionHeading, inspectionNotice };
