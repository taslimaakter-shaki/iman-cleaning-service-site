const { staffingOptions } = require("./_staffing-options");
const inspection = require("./_inspection-policy");
const PDFDocument = require("pdfkit");
const { unitsFor, unitLabel, hasRoomAnswers, conditionSections } = require("./_document-details");
const { roomsForUnit } = require("../../booking-conditions");

const COLORS = {
  ink: "#16363d",
  muted: "#607579",
  teal: "#0b7285",
  green: "#639b38",
  caution: "#a84f08",
  cautionPale: "#fff6e8",
  line: "#d7e5e3",
  pale: "#f2f8f7"
};

const LABELS = {
  serviceIntent: "Type of help requested",
  requestedService: "Requested service",
  cleaningCategory: "Cleaning category",
  propertyStatus: "Property status",
  propertyType: "Property type",
  serviceZip: "Service ZIP code",
  unitCount: "Number of units",
  propertyOver2000: "Property larger than 2,000 sq. ft.",
  squareFootage: "Approximate property square footage",
  waterDamage: "Water or flood damage",
  recentRenovation: "Recent renovation or construction",
  excessiveBelongings: "Belongings limiting access",
  utilitiesAvailable: "Electricity and water available",
  unsafeConditions: "Unsafe or restricted conditions reported",
  clutter: "Clutter level",
  buildup: "Buildup level",
  hazards: "Safety concerns",
  lastCleaned: "Last professionally cleaned",
  condition: "Reported condition",
  bedrooms: "Bedrooms",
  fullBathrooms: "Full bathrooms",
  halfBathrooms: "Half bathrooms",
  hasLivingRoom: "Living room",
  hasDiningRoom: "Dining room",
  kitchen: "Kitchen",
  livingDining: "Living and dining area",
  hasPets: "Pets in the property",
  petCount: "Number of pets",
  petType: "Pet type",
  otherPetType: "Other pet type",
  refrigeratorCleaning: "Inside refrigerator",
  ovenCleaning: "Inside oven",
  dishwasher: "Inside dishwasher",
  smallAirFryer: "Small air fryer",
  cabinetsDrawers: "Cabinets and drawers",
  additionalCleaning: "Additional cleaning requested",
  hours: "Organization labor-hours"
};
Object.assign(LABELS, {
  houseFloorSelection: "Selected floors", propertyHasPets: "Pets currently at the property",
  propertyPetCount: "Total number of pets", propertySheddingPetCount: "Pets counted toward the pet fee",
  cabinetCount: "Cabinet doors", drawerCount: "Kitchen drawers", kitchens: "Kitchens"
});

const OMIT_UNIT_KEYS = new Set([
  "unitNumber", "tierKey", "tierLabel", "squareFootage", "baseItems", "addOns",
  "basePrice", "baseSubtotal", "addOnTotal", "addOnSubtotal", "subtotal",
  "subtotalCents", "price", "manHours", "teamHours", "cleanerCount", "packageId",
  "serviceZip"
]);

function safeText(value) {
  return String(value ?? "")
    .replace(/[\u2010-\u2015]/g, "-")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u00bd/g, "1/2")
    .replace(/\u00d7/g, "x")
    .replace(/[^\x09\x0A\x0D\x20-\x7E]/g, "");
}

function friendlyLabel(key) {
  if (LABELS[key]) return LABELS[key];
  return safeText(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^./, (letter) => letter.toUpperCase());
}

const CLUTTER_LABELS = {
  low: "Little or no clutter - Floors and surfaces are mostly clear.",
  moderate: "Moderate clutter - Some belongings are scattered on floors or surfaces.",
  several: "Significant clutter - Several areas have scattered items that limit cleaning access.",
  heavy: "Heavy clutter - Many belongings cover floors or surfaces, making cleaning difficult."
};

const BUILDUP_LABELS = {
  none: "Light - Regular dust and dirt, with no unusual buildup.",
  some: "Moderate - Noticeable grease, grime, soap scum, or dirt buildup.",
  heavy: "Heavy - Thick grease, stubborn grime, or extensive buildup."
};

function friendlyValue(value, key = "") {
  if (key === "dishwasher" && value === "empty") return "Included - dishwasher must be empty before arrival";
  if (key === "dishwasher" && value === "not-empty") return "Included - dishwasher will not be empty";
  if (key === "houseFloorSelection") {
    if (typeof value === "string") {
      try { value = JSON.parse(value); } catch { return safeText(value); }
    }
    if (Array.isArray(value)) return value.map(name => safeText(name)).join("; ");
  }
  if (["refrigerator", "refrigeratorCleaning"].includes(key) && typeof value === "string") {
    const labels = { no: "No", empty: "Yes (empty)", "not-empty": "Yes (not empty)" };
    const label = labels[value.trim().toLowerCase()];
    if (label) return label;
  }
  if (["clutter", "buildup"].includes(key) && typeof value === "string") {
    const labels = key === "clutter" ? CLUTTER_LABELS : BUILDUP_LABELS;
    const label = labels[value.trim().toLowerCase()];
    if (label) return label;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (item && typeof item === "object") {
        const type = item.type ? friendlyValue(item.type) : "Item";
        const quantity = Number(item.quantity || 0);
        return quantity ? `${type}: ${quantity}` : type;
      }
      return friendlyValue(item);
    }).filter(Boolean).join("; ");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([, nested]) => nested !== "" && nested !== null && nested !== undefined)
      .map(([key, nested]) => `${friendlyLabel(key)}: ${friendlyValue(nested, key)}`)
      .join("; ");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  const text = safeText(value).replace(/_/g, " ").trim();
  if (!text) return "";
  if (["yes", "no"].includes(text.toLowerCase())) {
    return text[0].toUpperCase() + text.slice(1).toLowerCase();
  }
  return text.replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function moneyFromCents(cents) {
  return `$${(Math.max(0, Number(cents) || 0) / 100).toFixed(2)}`;
}

function formatAppointment(booking, record) {
  const schedule = booking?.schedule;
  if (schedule) {
    const date = new Date(schedule);
    if (Number.isFinite(date.getTime())) {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        weekday: "long",
        year: "numeric",
        month: "long",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit"
      }).format(date);
    }
  }
  return [record?.serviceDate, record?.serviceTime].filter(Boolean).join(" at ");
}

function answerRows(source, omitted = new Set()) {
  return Object.entries(source || {})
    .filter(([key, value]) => !omitted.has(key) && value !== "" && value !== null && value !== undefined)
    .map(([key, value]) => [friendlyLabel(key), friendlyValue(value, key)])
    .filter(([, value]) => value);
}

function compactValue(value, key = "") {
  if (Array.isArray(value)) {
    return value.map((item) => compactValue(item)).filter(Boolean).join("; ");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .filter(([, nested]) => {
        if (nested === "" || nested === null || nested === undefined || nested === false) return false;
        if (typeof nested === "number" && nested <= 0) return false;
        return !["no", "none", "not included"].includes(String(nested).trim().toLowerCase());
      })
      .map(([key, nested]) => `${friendlyLabel(key)}: ${friendlyValue(nested, key)}`)
      .join("; ");
  }
  return friendlyValue(value, key);
}

function meaningfulUnitRows(source, omitted = new Set()) {
  return Object.entries(source || {})
    .filter(([key, value]) => {
      if (omitted.has(key) || value === "" || value === null || value === undefined || value === false) return false;
      if (typeof value === "number" && value <= 0) return false;
      const normalized = String(value).trim().toLowerCase();
      if (/^exclude/i.test(key) && ["no", "false", "0"].includes(normalized)) return false;
      if (/^(mold|hasPets|additionalCleaning|exteriorWindows)/i.test(key)
        && ["no", "none", "false", "0"].includes(normalized)) return false;
      return Boolean(compactValue(value));
    })
    .map(([key, value]) => [key, friendlyLabel(key), compactValue(value, key)]);
}

function formatTeamTime(estimate = {}) {
  const options = staffingOptions(estimate);
  if (options) return `${options}; service may be completed sooner`;
  const cleaners = Number(estimate.cleanerCount || 0);
  const totalMinutes = Math.round(Number(estimate.teamHours || 0) * 60);
  const duration = totalMinutes > 0
    ? [
        Math.floor(totalMinutes / 60) ? `${Math.floor(totalMinutes / 60)} ${Math.floor(totalMinutes / 60) === 1 ? "hour" : "hours"}` : "",
        totalMinutes % 60 ? `${totalMinutes % 60} minutes` : ""
      ].filter(Boolean).join(" ")
    : "";
  const team = cleaners ? `${cleaners} cleaning ${cleaners === 1 ? "professional" : "professionals"}` : "";
  return [team, duration ? `up to ${duration}; service may be completed sooner` : ""].filter(Boolean).join(" - ");
}

function formatAppointmentParts(booking, record) {
  const schedule = booking?.schedule ? new Date(booking.schedule) : null;
  if (schedule && Number.isFinite(schedule.getTime())) {
    const arrival = booking?.estimate?.arrivalPreference || {};
    const visits = [schedule];
    if (booking.estimate?.secondVisitSchedule) visits.push(new Date(booking.estimate.secondVisitSchedule));
    return {
      date: visits.map(date => new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York", weekday: "long", year: "numeric", month: "long", day: "numeric"
      }).format(date)).join(" and "),
      time: arrival.flexible && arrival.windowLabel
        ? `${arrival.windowLabel} estimated arrival window`
        : new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York", hour: "numeric", minute: "2-digit"
      }).format(schedule)
    };
  }
  return { date: record?.serviceDate || "", time: record?.arrivalWindow ? `${record.arrivalWindow} estimated arrival window` : record?.serviceTime || "" };
}

function customerInformation(booking, record, addedOrders) {
  const appointment = formatAppointmentParts(booking, record);
  return [
    ["Customer", booking?.client_name || record.customerName],
    ["Email", booking?.email || record.customerEmail],
    ["Phone", booking?.phone || record.customerPhone],
    ["Service address", booking?.address || record.serviceLocation],
    ["Service", [booking?.service_label || record.service, ...new Set(addedOrders.map(order => order.quote.pkg.serviceLabel))].filter(Boolean).join(" + ")],
    ["Service date", appointment.date],
    ["Estimated arrival time", appointment.time],
  ];
}

function serviceSections(booking, record) {
  const sections = [];
  const estimate = booking?.estimate || {};
  const units = unitsFor(estimate);
  const roomAnswers = hasRoomAnswers(estimate);
  const selectedService = safeText(
    estimate.eligibility?.requestedService || booking?.service || booking?.service_label || record?.service
  ).toLowerCase();
  const isMovingCleaning = selectedService === "move" || /move[ -]?(in|out)|moving cleaning/.test(selectedService);
  const omittedEligibility = new Set(["units", "movingKitchenPricingVersion", "kitchenPricingVersion", "roomConditionVersion"]);
  if (roomAnswers) ["clutter", "buildup", "grease", "dust", "roomConditions", "unitCount"].forEach(key => omittedEligibility.add(key));
  const eligibilityRows = answerRows(estimate.eligibility, omittedEligibility);
  if (roomAnswers) {
    const safety = eligibilityRows.find(([label]) => label === "Safety concerns");
    if (safety?.[1] === "None") safety[1] = "No pests or human/animal waste";
  }
  if (eligibilityRows.length) sections.push({ title: "Eligibility and prescreening answers", rows: eligibilityRows });

  const homeKeys = new Set([
    "bedrooms", "fullBathrooms", "halfBathrooms", "kitchens", "kitchen", "hasLivingRoom", "hasDiningRoom",
    "livingDining", "livingRooms", "diningRooms", "additionalRooms", "additionalRoomTypes", "squareFootage"
  ]);
  const selectionKeys = new Set([
    "refrigeratorCleaning", "ovenCleaning", "cabinetsDrawers", "refrigerator", "oven", "dishwasher", "smallAirFryer", "cabinets"
  ]);

  units.forEach((unit, index) => {
    const omittedUnitKeys = new Set(OMIT_UNIT_KEYS);
    if (roomAnswers) ["roomConditions", "roomConditionVersion", "clutter", "buildup", "dust", "grease", "moldAreas", "buildupAreas", "clutterAreas", "moldBathrooms", "moldFullBathrooms", "moldHalfBathrooms", "moldKitchen", "moldBedrooms", "moldBedroomCount", "moldLivingRoom"].forEach(key => omittedUnitKeys.add(key));
    if (roomAnswers && unit.cabinets !== "yes") ["cabinetCount", "drawerCount", "cabinetsEmpty"].forEach(key => omittedUnitKeys.add(key));
    const hasMovingKitchenDetails = isMovingCleaning && unit.movingKitchenPricingVersion === 1 && Array.isArray(unit.movingKitchens);
    if (hasMovingKitchenDetails) {
      ["movingKitchens", "movingKitchenPricingVersion", "refrigerator", "oven", "cabinets", "excludeKitchenItems", "excludeOven", "excludeRefrigerator", "excludeCabinets", "kitchenDiscount"].forEach(key => omittedUnitKeys.add(key));
    }
    // Counts duplicate the room selections already shown in home details.
    if (unit.livingDining === "combined" || unit.hasLivingRoom === "yes" || unit.hasLivingRoom === true) {
      omittedUnitKeys.add("livingRooms");
    }
    if (unit.livingDining === "combined" || unit.hasDiningRoom === "yes" || unit.hasDiningRoom === true) {
      omittedUnitKeys.add("diningRooms");
    }
    if (isMovingCleaning) {
      // Moving Cleaning requires an empty property. These questions are not
      // asked and must not appear as zero/negative answers in the record.
      omittedUnitKeys.add("cabinetCount");
      omittedUnitKeys.add("drawerCount");
      omittedUnitKeys.add("cabinetsEmpty");
    }
    const entries = meaningfulUnitRows(unit, omittedUnitKeys);
    const suffix = roomAnswers || estimate.eligibility?.propertyType === "house" ? ` - ${unitLabel(estimate, index)}`
      : units.length > 1 ? ` - unit ${index + 1}` : "";
    const homeRows = roomAnswers ? roomsForUnit(unit).map(room => [room.label, "Selected"])
      : entries.filter(([key]) => homeKeys.has(key)).map(([, label, value]) => [label, value]);
    const selectionRows = entries.filter(([key]) => selectionKeys.has(key)).map(([key, label, value]) => {
      if (!roomAnswers) return [label, value];
      const labels = { refrigerator: "Inside refrigerator", refrigeratorCleaning: "Inside refrigerator", oven: "Inside oven", ovenCleaning: "Inside oven", cabinets: "Inside cabinets and drawers" };
      return [labels[key] || label, value === "No" ? "Not selected" : value === "Yes (empty)" ? "Included - refrigerator will be empty" : value === "Yes" ? "Included" : value];
    });
    const conditionRows = entries.filter(([key]) => /(buildup|clutter|mold|construction|condition)/i.test(key))
      .map(([, label, value]) => [label, value]);
    const usedKeys = new Set(entries
      .filter(([key]) => homeKeys.has(key) || selectionKeys.has(key) || /(buildup|clutter|mold|construction|condition)/i.test(key))
      .map(([key]) => key));
    const otherRows = entries.filter(([key]) => !usedKeys.has(key)).map(([, label, value]) => [label, value]);
    if (homeRows.length) sections.push({ title: `Home details and selected rooms${suffix}`, rows: homeRows });
    if (selectionRows.length) sections.push({ title: `Included service selections and extras${suffix}`, rows: selectionRows });
    if (hasMovingKitchenDetails) unit.movingKitchens.forEach((kitchen, kitchenIndex) => {
      sections.push({ title: `Kitchen ${kitchenIndex + 1} interior cleaning${suffix}`, rows: [
        ["Inside oven", kitchen.excludeOven === "yes" ? "Excluded" : "Included"],
        ["Inside refrigerator", kitchen.excludeRefrigerator === "yes" ? "Excluded" : "Included - empty before arrival"],
        ["Inside cabinets and drawers", kitchen.excludeCabinets === "yes" ? "Excluded" : `${kitchen.cabinetCount} cabinet doors and ${kitchen.drawerCount} drawers - empty before arrival`],
        ...["dishwasher", "smallAirFryer"].filter(key => kitchen[key]).map(key => [
          friendlyLabel(key), kitchen[key] === "no" ? "Not selected" : key === "dishwasher" ? friendlyValue(kitchen[key], key) : "Included"
        ])
      ] });
    });
    if (conditionRows.length) sections.push({ title: `Reported condition by area${suffix}`, rows: conditionRows });
    if (otherRows.length) sections.push({ title: `Additional service details${suffix}`, rows: otherRows });
  });
  if (roomAnswers) sections.push(...conditionSections(estimate));
  return sections;
}

function visitInstructions(booking) {
  const sections = [];
  const estimate = booking?.estimate || {};
  if ((booking?.addons || []).length) {
    sections.push({ title: "Selected priorities", rows: [["Priorities and extras", booking.addons.join(", ")]] });
  }

  // New bookings keep the customer's text separate from generated staff summaries.
  // Older online bookings appended it after the explicit Customer notes marker.
  const customerNotes = typeof estimate.customerNotes === "string"
    ? estimate.customerNotes.trim()
    : String(booking?.notes || "").match(/(?:^|\s)Customer notes:\s*([\s\S]*)/)?.[1]?.split("\nPAID BOOKING CONFLICT:")[0].trim() || "";
  if (customerNotes) {
    sections.push({
      title: "Customer notes - review before service",
      rows: [["Customer instructions", customerNotes]],
      tone: "caution"
    });
  }
  return sections;
}

function buildSections({ booking, record }) {
  const estimate = booking?.estimate || {};
  const addedModel = require('./_added-services-model');
  const addedOrders = addedModel.confirmed(booking);
  const agreementAcceptance = estimate.agreementAcceptance || {};
  const agreementVersion = inspection.agreementVersion(estimate, record);
  const inspectionNotice = inspection.inspectionNotice(estimate, record);
  const customerRows = [
    ["Order number", booking?.estimate?.orderNumber || record.orderNumber],
    ["Booking reference", booking?.id || record.quoteId],
    ["Booking status", "Confirmed"],
    ...customerInformation(booking, record, addedOrders),
    ["Team and maximum time", formatTeamTime(estimate)]
  ].filter(([, value]) => value);

  const sections = [{ title: "Booking and customer information", rows: customerRows }];
  if (estimate.externalPaymentTerms) sections.push({ title: "External payment terms", rows: [
    ["Terms", estimate.externalPaymentTerms.text],
    ["Customer acceptance evidence recorded by staff", estimate.externalPaymentTerms.acceptedEvidence],
    ["Recorded at", estimate.externalPaymentTerms.recordedAt]
  ] });
  sections.push(...serviceSections(booking, record));

  if (inspection.guaranteeOnly(estimate) && inspectionNotice) {
    sections.push({ title: inspection.inspectionHeading(estimate), rows: [["Reclean policy", inspectionNotice]] });
  } else if (inspectionNotice) {
    const answer = { yes: "Yes", no: "No", unsure: "I'm not sure yet" }[estimate.inspectionAvailable];
    const question = estimate.agreementAcceptance?.inspectionAcknowledgment?.policyVersion === inspection.WALKTHROUGH_POLICY_VERSION
      ? inspection.QUESTION : inspection.ORIGINAL_QUESTION;
    sections.push({ title: "Final inspection", rows: [
      ...(answer ? [[question, answer]] : []),
      ["Inspection instructions", inspectionNotice]
    ] });
  }
  sections.push(...visitInstructions(booking));

  for (const order of addedOrders) {
    sections.push({title:`Added service - ${order.quote.pkg.serviceLabel}`, rows:[
      ['Total work-hours', String(order.workHours)],
      ['Payment', order.status === 'captured' ? 'Paid' : 'Not paid']
    ]});
    const added = addedModel.serviceBooking(booking, order);
    const details = buildSections({booking:added, record:{}}).filter(section =>
      !['Booking and customer information','Eligibility and prescreening answers','Rescheduling and cancellation policy','Agreement confirmation'].includes(section.title));
    sections.push(...details.map(section => ({...section, title:`Added service: ${section.title}`, rows:section.rows.map(([label,value]) => [order.quote.serviceKey === 'hourly' && label === 'Organization labor-hours' ? 'How many work-hours do you need to hire us for?' : label,value])})));
  }

  sections.push({
    title: "Rescheduling and cancellation policy",
    rows: [
      ["Approval required", "Every appointment change requires IMAN approval and availability. Your original appointment remains confirmed until the change is approved."],
      ["At least 48 hours ahead", "One approved reschedule is free. Exactly 48 hours before the appointment is outside the late window."],
      ["Less than 48 hours ahead", "An approved late reschedule costs 10% of the booked cleaning price, including tax and excluding separate rush or additional-work charges. This fee is separate from the cleaning payment."],
      ["Changing arrival preferences", "The selected arrival preference replaces the previous flexibility discount. Choosing a single estimated arrival time carries no flexibility discount. The customer accepts the revised cleaning total before submitting the request. After approval a revised invoice is issued, payments are credited, and any excess payment is refunded."],
      ["Second or later request", "Direct contact with IMAN and approval are required. The 10% fee applies if the request is received less than 48 hours before the appointment."],
      ["Cancellation after a late reschedule", "The 25% cancellation fee still applies regardless of the new appointment date. Paid late-rescheduling fees are credited toward it. A paid 10% fee leaves 15% to retain from the deposit; the date change does not restore free cancellation."],
      ["Payment method", estimate.payment?.provider === "external" ? "External payment verified by IMAN. Any balance, booking fee or refund is handled separately; no automatic card charge is authorized." : "Approved booking fees are charged to the same saved payment method used for the 25% deposit. Amounts already paid are not charged twice. A failed or unverified fee payment does not confirm a new appointment."],
      ["If IMAN cancels", "Paid rescheduling fees are refunded."],
      ["Policy and acceptance", [...inspection.INSPECTION_VERSIONS, "2026-10-30-arrival-rescheduling-v2"].includes(agreementVersion)
        ? "This policy is included in the Service Agreement for this booking. The recorded acceptance details follow below."
        : "Current policy for new bookings and separately accepted appointment-change requests. This summary does not change or replace the original agreement acceptance recorded below."],
      ["Service Agreement", "https://www.imancleaningservice.com/agreement.html"]
    ]
  });

  const change = estimate.rescheduling?.request;
  if (change?.status === "approved" && change.pricing) sections.push({ title: "Approved appointment change", rows: [
    ["Arrival preference", change.pricing.preference.key === 'exact' ? 'Estimated arrival time' : `${change.pricing.preference.label} ${change.pricing.preference.windowLabel || ''}`],
    ["Revised cleaning total", `$${(change.pricing.totalCents/100).toFixed(2)}`],
    ["Customer accepted price at", change.priceAcceptedAt],
    ["Approved at", change.decidedAt],
    ["Request reference", change.id]
  ] });
  sections.push({
    title: "Agreement confirmation",
    rows: [
      ["Agreement accepted", "Yes"],
      ["Agreement version", agreementVersion || "Current Service Agreement"],
      ["Agreement presented at", agreementAcceptance.presentedAt],
      ["Agreement scrolled to end at", agreementAcceptance.scrolledToEndAt],
      ["Customer accepted at", agreementAcceptance.customerAcceptedAt],
      ["Acceptance recorded at", agreementAcceptance.serverRecordedAt || record.agreementAcceptedAt],
      ["Acceptance method", agreementAcceptance.acceptanceMethod === "scroll_to_end_typed_name_then_checkbox" ? "Scrolled to the end, typed legal name, then checked acceptance" : agreementAcceptance.acceptanceMethod],
      ["Acceptance statement", agreementAcceptance.acceptanceText],
      ["Electronically signed by", agreementAcceptance.signedName],
      ["Agreement record hash", agreementAcceptance.recordHash],
      ["Agreement copy", agreementAcceptance.agreementUrl],
      ...(Array.isArray(agreementAcceptance.keyTerms)
        ? agreementAcceptance.keyTerms.map((term) => ["Key term accepted", term])
        : [])
    ].filter(([, value]) => value)
  });
  return sections;
}

function buildBookingConfirmationPdf({ booking = null, record }) {
  return renderBookingPdf(buildSections({ booking, record }), {
    title: `Booking confirmation ${safeText(booking?.id || record?.quoteId || "")}`,
    subject: "Customer booking answers, agreement, and payment confirmation",
    heading: "Complete Booking Record",
    eyebrow: "BOOKING CONFIRMED"
  });
}

function renderBookingPdf(sections, { title, subject, heading, eyebrow }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", margin: 54, bufferPages: true, info: {
      Title: title,
      Author: "Iman Cleaning Service LLC",
      Subject: subject
    } });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));

    const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    doc.rect(0, 0, doc.page.width, 12).fill(COLORS.teal);
    doc.fillColor(COLORS.green).font("Helvetica-Bold").fontSize(8).text(eyebrow);
    doc.moveDown(0.35);
    doc.fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(19).text(heading);
    doc.moveDown(0.75);

    const ensureSpace = (height = 90) => {
      if (doc.y + height > doc.page.height - 66) doc.addPage();
    };
    const section = (title, rows, tone = "default") => {
      if (!rows.length) return;
      if (title === "Rescheduling and cancellation policy" || title === "Agreement confirmation") doc.addPage();
      if (tone === "caution") {
        const boxX = doc.page.margins.left;
        const boxPadding = 12;
        const label = safeText(rows[0]?.[0] || "Customer instructions");
        const value = safeText(rows[0]?.[1] || "");
        doc.font("Helvetica-Bold").fontSize(8.5);
        const labelHeight = doc.heightOfString(label, { width: pageWidth - (boxPadding * 2) });
        doc.font("Helvetica").fontSize(8.5);
        const valueHeight = doc.heightOfString(value, { width: pageWidth - (boxPadding * 2) });
        const boxHeight = 38 + labelHeight + valueHeight + (boxPadding * 2);
        ensureSpace(boxHeight + 13);
        const boxY = doc.y;
        doc.lineWidth(1.2).roundedRect(boxX, boxY, pageWidth, boxHeight, 7)
          .fillAndStroke(COLORS.cautionPale, COLORS.caution);
        doc.fillColor(COLORS.caution).font("Helvetica-Bold").fontSize(9.5)
          .text(safeText(title).toUpperCase(), boxX + boxPadding, boxY + boxPadding, {
            width: pageWidth - (boxPadding * 2),
            lineBreak: false
          });
        const labelY = boxY + boxPadding + 24;
        doc.fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(8.5)
          .text(label, boxX + boxPadding, labelY, { width: pageWidth - (boxPadding * 2) });
        doc.fillColor(COLORS.ink).font("Helvetica").fontSize(8.5)
          .text(value, boxX + boxPadding, labelY + labelHeight + 4, { width: pageWidth - (boxPadding * 2) });
        doc.y = boxY + boxHeight + 13;
        return;
      }
      ensureSpace(75);
      const headerY = doc.y;
      doc.roundedRect(doc.page.margins.left, headerY, pageWidth, 25, 6).fill(COLORS.pale);
      doc.fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(9.5)
        .text(safeText(title), doc.page.margins.left + 10, headerY + 6, {
          width: pageWidth - 20,
          lineBreak: false
        });
      doc.y = headerY + 34;
      rows.forEach(([label, value]) => {
        const labelWidth = 145;
        const cleanLabel = safeText(label);
        const cleanValue = safeText(value);
        doc.font("Helvetica-Bold").fontSize(8.5);
        const labelHeight = doc.heightOfString(cleanLabel, { width: labelWidth });
        doc.font("Helvetica").fontSize(8.5);
        const valueHeight = doc.heightOfString(cleanValue, { width: pageWidth - labelWidth - 14 });
        ensureSpace(Math.max(labelHeight, valueHeight) + 8);
        const y = doc.y;
        doc.fillColor(COLORS.ink).font("Helvetica-Bold").fontSize(8.5)
          .text(cleanLabel, doc.page.margins.left, y, { width: labelWidth });
        doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8.5)
          .text(cleanValue, doc.page.margins.left + labelWidth + 14, y, { width: pageWidth - labelWidth - 14 });
        doc.y = Math.max(doc.y, y + labelHeight, y + valueHeight) + 5;
        doc.moveTo(doc.page.margins.left, doc.y - 2).lineTo(doc.page.width - doc.page.margins.right, doc.y - 2)
          .strokeColor(COLORS.line).lineWidth(0.5).stroke();
      });
      doc.moveDown(0.4);
    };

    sections.forEach(({ title, rows, tone }) => section(title, rows, tone));

    const range = doc.bufferedPageRange();
    for (let index = range.start; index < range.start + range.count; index += 1) {
      doc.switchToPage(index);
      doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8)
        .text(`Iman Cleaning Service LLC | 929-232-1930 | Page ${index + 1} of ${range.count}`,
          doc.page.margins.left, doc.page.height - doc.page.margins.bottom - 10,
          { width: pageWidth, align: "center", lineBreak: false });
    }
    doc.end();
  });
}

module.exports = {
  buildBookingConfirmationPdf,
  buildSections,
  customerInformation,
  serviceSections,
  visitInstructions,
  renderBookingPdf,
  friendlyLabel,
  friendlyValue
};
