const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const originalLoad = Module._load;
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === "googleapis") return { google: {} };
  return originalLoad(request, parent, isMain);
};

const { buildBookingConfirmationPdf, buildSections } = require("../api/booking/_confirmation-pdf");
const { cleanerSections, buildCleanerPdf } = require("../api/booking/_cleaner-pdf");
const { buildPaymentReceiptPdf, pricingRows } = require("../api/booking/_payment-receipt-pdf");
const { AGREEMENT_VERSION } = require("../api/booking/_inspection-policy");
const { buildCustomerEmail, selectedServiceDetailsUrl } = require("../api/quote/_payment-record");

const booking = {
  id: "BK-PDF-TEST",
  status: "New",
  service: "standard",
  service_label: "Standard Cleaning",
  schedule: "2026-08-24T13:00:00.000Z",
  client_name: "Amina Customer",
  phone: "929-555-0188",
  email: "amina@example.com",
  address: "123 Main Street, Apt 4B, Queens, NY, 11432",
  addons: ["Inside refrigerator", "Inside oven"],
  notes: "Customer requested special attention in the kitchen. Maximum labor: 5 labor-hours; two-person team for up to 2.5 hours. Service may be completed sooner.",
  estimate: {
    customerNotes: "Please focus on the kitchen.\nLeave the bedroom door closed.",
    manHours: 5,
    teamHours: 2.5,
    cleanerCount: 2,
    subtotal: 355.91,
    tax: 31.59,
    total: 387.50,
    agreementVersion: "2026-08-09-deposit-and-balance-authorization-v1",
    eligibility: {
      serviceIntent: "cleaning",
      requestedService: "standard",
      propertyStatus: "occupied",
      propertyType: "residential",
      serviceZip: "11432",
      unitCount: 1,
      utilitiesAvailable: "yes",
      clutter: "low",
      buildup: "none",
      hazards: "none"
    },
    units: [{
      unitNumber: 1,
      bedrooms: 2,
      fullBathrooms: 1,
      halfBathrooms: 0,
      hasPets: "yes",
      petCount: 2,
      petType: "cats-and-dogs",
      refrigeratorCleaning: "empty",
      ovenCleaning: "yes",
      baseItems: [{ label: "2 bedrooms", amount: 91.85 }],
      addOns: [{ label: "Inside refrigerator", amount: 40 }]
    }],
    payment: { totalCents: 38750, depositCents: 9688, remainingCents: 29062 }
  }
};

const record = {
  quoteId: booking.id,
  customerName: booking.client_name,
  customerEmail: booking.email,
  customerPhone: booking.phone,
  serviceLocation: booking.address,
  service: booking.service_label,
  serviceDate: "2026-08-24",
  serviceTime: "9:00 AM",
  totalAmount: "$387.50",
  paidAmount: "$96.88",
  remainingAmount: "$290.62",
  paymentType: "deposit_25",
  balanceCollection: "automatic_48h_authorization",
  paymentStatus: "paid",
  paymentMethod: "VISA ending in 4242",
  paymentIntentId: "pi_test_booking_confirmation",
  originalAmount: "$430.56",
  discountLabel: "FALL10 — First-time customer fall discount",
  discountAmount: "-$43.06",
  paidAt: "2026-08-23T20:30:00.000Z",
  agreementAcceptedAt: "2026-08-23T20:29:30.000Z",
  stripeReceiptUrl: "https://pay.stripe.com/receipts/test",
  stripeInvoiceUrl: "https://invoice.stripe.com/test"
};

(async () => {
  const example = {
    ...booking, addons: ["Kitchen", "Floors"], notes: "Private - $355.91 including tax",
    estimate: {
      ...booking.estimate, orderNumber: "Private-order", externalPaymentTerms: { text: "Private" },
      agreementAcceptance: { version: AGREEMENT_VERSION, signedName: "Private signature",
        inspectionAcknowledgment: { policyVersion: require("../api/booking/_inspection-policy").POLICY_VERSION } }
    }
  };
  const customer = buildSections({booking:example,record});
  const cleaner = cleanerSections(example);
  const lead = cleanerSections(example,example.schedule,{includeContact:true});
  assert.deepEqual(lead[0].rows,customer[0].rows.slice(3,10));
  assert.deepEqual(cleaner[0].rows.map(row=>row[0]), ["Customer","Service address","Service","Service date","Estimated arrival time"]);
  assert.doesNotMatch(JSON.stringify(cleaner),/amina@example|929-555|Email|Phone/);
  const typed = {...example,estimate:{...example.estimate,
    customerNotes:"Use gate 501. Call (929) 555-0188, +19295550188 or amina@example.com. Watch for the dog."}};
  const safe = JSON.stringify(cleanerSections(typed));
  assert.match(safe,/Use gate 501.*Watch for the dog/);
  assert.doesNotMatch(safe,/0188|amina@/);
  assert.match(JSON.stringify(cleanerSections(typed,typed.schedule,{includeContact:true})),/amina@example/);
  assert.match(JSON.stringify(customer), /100% Satisfaction Guarantee/);
  assert.deepEqual(cleaner.slice(1), customer.slice(
    customer.findIndex(s=>s.title.startsWith("Eligibility")),
    customer.findIndex(s=>s.tone==="caution")+1
  ).filter(s=>s.title!=="100% Satisfaction Guarantee"));
  const sensitive = /Private|order number|booking|status.*Confirmed|maximum time|team members|payment|price|fee|tax|labor|discount|agreement|policy|guarantee|reclean|refund|\$/i;
  assert.doesNotMatch(JSON.stringify(cleaner), sensitive);
  const extra = {
    ...example, addons: ["Kitchen", "Private $50"], estimate: {
      ...example.estimate, eligibility: {...example.estimate.eligibility, propertySheddingPetCount: 2, secret:"Private"},
      units: [{...example.estimate.units[0], kitchenDiscount:25, internalMemo:"Private", additionalRoomTypes:{office:1,hidden:"Private"}}],
      secondVisitSchedule: "2026-08-25T17:00:00Z",
      addedServices:[{confirmedAt:"2026-08-24",status:"captured",quote:{pkg:{serviceLabel:"Moving Cleaning",price:450},notes:"Private"}}]
    }
  };
  const second = cleanerSections(extra, extra.estimate.secondVisitSchedule);
  assert.doesNotMatch(JSON.stringify(second),sensitive);
  assert.deepEqual(second[0].rows.slice(-2),[["Service date","Tuesday, August 25, 2026"],["Estimated arrival time","1:00 PM"]]);
  assert.match(JSON.stringify(second), /Shedding pets/);
  const legacy = cleanerSections({...booking,estimate:{},notes:"Private\nCustomer notes: Use side gate.\nProperty type: apartment\nUnit 1: $400"});
  assert.deepEqual(legacy.at(-1).rows,[["Customer instructions","Use side gate."]]);
  assert.doesNotMatch(JSON.stringify(cleanerSections({...booking,estimate:{}})), /Maximum labor/);
  const pricedNotes = cleanerSections({...example,service_label:"Deep Cleaning/Detail Cleaning · $460",
    estimate:{...example.estimate,customerNotes:"Gate 501. Paid 135. Discount 10%. New amount USD 230.00. Please mop."}});
  assert.doesNotMatch(JSON.stringify(pricedNotes), /460|135|10%|230\.00/);
  assert.match(JSON.stringify(pricedNotes), /Gate 501.*Please mop/);
  const visitPdf = await buildCleanerPdf(example);
  assert.equal(visitPdf.subarray(0,5).toString(),"%PDF-");
  assert.doesNotMatch(visitPdf.toString("latin1"),/BK-PDF-TEST|Booking confirmation|Private signature/);

  const serviceLinkCases = [
    ["standard", "Standard Cleaning", "recurring-cleaning.html"],
    ["recurring", "Recurring Cleaning Service", "recurring-cleaning.html"],
    ["deep", "Deep Cleaning", "deep-cleaning.html"],
    ["details", "Detailed Cleaning", "deep-cleaning.html"],
    ["move", "Move-In Cleaning", "move-in-move-out-cleaning.html"],
    ["post", "Post-Construction Cleaning", "post-construction-cleaning.html"],
    ["hourly", "Hourly Organization Service", "hourly-organization-service.html"],
    ["", "Hourly Organization Service", "hourly-organization-service.html"],
    ["organization", "Organization", "services-hub.html"],
    ["window", "Window Cleaning", "services-hub.html"],
    ["", "Airbnb Cleaning", "airbnb-cleaning.html"],
    ["", "Office Cleaning", "office-cleaning.html"],
    ["", "Retail Store Cleaning", "retail-store-cleaning.html"],
    ["", "Restaurant Cleaning", "restaurant-cleaning.html"],
    ["", "Medical Clinic Cleaning", "medical-clinic-cleaning.html"],
    ["", "Janitorial Cleaning", "janitorial-recurring-cleaning.html"],
    ["", "Commercial Cleaning", "commercial-cleaning.html"]
  ];
  serviceLinkCases.forEach(([service, serviceLabel, expectedPage]) => {
    assert.equal(
      selectedServiceDetailsUrl({ service: serviceLabel }, { service, service_label: serviceLabel, estimate: {} }),
      `https://www.imancleaningservice.com/${expectedPage}`,
      `${serviceLabel} uses its expected service-details page`
    );
  });
  assert.equal(
    selectedServiceDetailsUrl(
      { service: "Custom Service", serviceDescriptionUrl: "https://www.imancleaningservice.com/custom-details.html" },
      { service: "custom", estimate: {} }
    ),
    "https://www.imancleaningservice.com/custom-details.html",
    "A validated custom-quote service-details URL takes priority"
  );

  // Existing records store option codes in eligibility and per-unit details.
  const optionLabels = {
    low: "Little or no clutter - Floors and surfaces are mostly clear.",
    moderate: "Moderate clutter - Some belongings are scattered on floors or surfaces.",
    several: "Significant clutter - Several areas have scattered items that limit cleaning access.",
    heavy: "Heavy clutter - Many belongings cover floors or surfaces, making cleaning difficult."
  };
  for (const [clutter, label] of Object.entries(optionLabels)) {
    const details = buildSections({ booking: { ...booking, estimate: {
      ...booking.estimate,
      eligibility: { clutter, units: [{ clutter }] },
      units: [{ clutter, refrigerator: "not-empty", refrigeratorCleaning: "empty" }]
    } }, record });
    const rows = details.flatMap(section => section.rows);
    assert(rows.some(([name, value]) => name === "Clutter level" && value === label));
    assert(rows.some(([name, value]) => name === "Refrigerator" && value === "Yes (not empty)"));
    assert(rows.some(([name, value]) => name === "Inside refrigerator" && value === "Yes (empty)"));
  }

  for (const [buildup, expected] of Object.entries({
    none: "Light - Regular dust and dirt, with no unusual buildup.",
    some: "Moderate - Noticeable grease, grime, soap scum, or dirt buildup.",
    heavy: "Heavy - Thick grease, stubborn grime, or extensive buildup."
  })) {
    const result = buildSections({ booking: { ...booking, estimate: {
      ...booking.estimate, eligibility: { buildup }, units: [{ buildup }]
    } }, record });
    const rows = result.flatMap(section => section.rows).filter(([label]) => label === "Buildup level");
    assert.equal(rows.length, 2);
    assert(rows.every(([, value]) => value === expected));
  }

  const roomSections = buildSections({ booking: { ...booking, estimate: {
    ...booking.estimate,
    units: [{ bedrooms: 1, kitchens: 1, fullBathrooms: 1, livingDining: "combined",
      hasLivingRoom: "yes", hasDiningRoom: "yes", livingRooms: 1, diningRooms: 1 }]
  } }, record });
  const homeSection = roomSections.find(section => section.title === "Home details and selected rooms");
  assert(homeSection.rows.some(([label, value]) => label === "Living and dining area" && value === "Combined"));
  assert(homeSection.rows.some(([label]) => label === "Living room"));
  assert(homeSection.rows.some(([label]) => label === "Dining room"));
  assert(!roomSections.some(section => section.title === "Additional service details"));
  assert(!roomSections.flatMap(section => section.rows).some(([label]) => ["Living Rooms", "Dining Rooms"].includes(label)));
  const legacyRooms = buildSections({ booking: { ...booking, estimate: {
    ...booking.estimate, units: [{ livingRooms: 2, diningRooms: 1, hours: 3 }]
  } }, record });
  assert(legacyRooms.find(section => section.title === "Home details and selected rooms").rows.some(([label, value]) => label === "Living Rooms" && value === "2"));
  assert(legacyRooms.find(section => section.title === "Additional service details").rows.some(([label]) => label === "Organization labor-hours"));

  const sections = buildSections({ booking, record });
  assert.ok(sections.some((section) => section.title === "Eligibility and prescreening answers"));
  assert.equal(sections.some((section) => /pricing|payment/i.test(section.title)), false,
    "The booking record does not duplicate itemized pricing or payment receipt details");
  assert.ok(sections.flatMap((section) => section.rows).some(([label, value]) => label === "Service ZIP code" && value === "11432"));
  assert.ok(sections.flatMap((section) => section.rows).some(([label, value]) => label === "Booking reference" && value === booking.id));
  const policySection = sections.find(section => section.title === "Rescheduling and cancellation policy");
  const policyText = policySection.rows.map(row => row.join(": ")).join(" ");
  assert.match(policyText, /10%/);
  assert.match(policyText, /25%/);
  assert.match(policyText, /15%/);
  assert.match(policyText, /same saved payment method/);
  assert.match(policyText, /original appointment remains confirmed/);
  assert.match(policyText, /does not change or replace the original agreement acceptance/);
  assert.equal(sections.find(section => section.title === "Agreement confirmation").rows.find(row => row[0] === "Agreement version")[1], booking.estimate.agreementVersion);
  const customerNotesSection = sections.find((section) => section.title === "Customer notes - review before service");
  assert.equal(customerNotesSection?.tone, "caution");
  assert.deepEqual(customerNotesSection?.rows, [["Customer instructions", booking.estimate.customerNotes]]);

  for (const [notes, stored, expected] of [
    ["Property type: apartment. Package: Personalized Standard Cleaning. Maximum labor: 5 labor-hours.", undefined, ""],
    ["Property type: apartment. Priorities: Kitchen. Customer notes: Please use the side door.\nBring supplies.", undefined, "Please use the side door.\nBring supplies."],
    ["Property type: apartment. Customer notes: stale text", "", ""],
    ["Property type: apartment. Customer notes: old", "Customer's exact note.", "Customer's exact note."],
    ["Internal staff instruction", undefined, ""]
  ]) {
    const estimate = { ...booking.estimate };
    delete estimate.customerNotes;
    if (stored !== undefined) estimate.customerNotes = stored;
    const result = buildSections({ booking: { ...booking, notes, estimate }, record });
    const noteSection = result.find(section => section.title === "Customer notes - review before service");
    if (expected) assert.deepEqual(noteSection.rows, [["Customer instructions", expected]]);
    else assert.equal(noteSection, undefined);
  }

  const movingSections = buildSections({
    booking: {
      ...booking,
      service: "move",
      service_label: "Move-In Cleaning",
      estimate: {
        ...booking.estimate,
        eligibility: { ...booking.estimate.eligibility, requestedService: "move" },
        units: [{
          bedrooms: 1,
          kitchens: 1,
          cabinets: "included",
          cabinetCount: 0,
          drawerCount: 0,
          cabinetsEmpty: "no"
        }]
      }
    },
    record: { ...record, service: "Move-In Cleaning" }
  });
  const movingDetailRows = movingSections.flatMap((section) => section.rows || []);
  assert.equal(movingDetailRows.some(([label]) => ["Cabinet Count", "Drawer Count", "Cabinets Empty"].includes(label)), false,
    "Moving Cleaning records do not show cabinet-readiness questions that were not asked");

  const movingKitchenSections = buildSections({booking: {...booking,service:'move',service_label:'Moving Cleaning',estimate: {
    ...booking.estimate,eligibility:{requestedService:'move',movingKitchenPricingVersion:1},
    units:[{movingKitchenPricingVersion:1,refrigerator:'per-kitchen',oven:'per-kitchen',cabinets:'per-kitchen',movingKitchens:[
      {excludeOven:'no',excludeRefrigerator:'no',excludeCabinets:'no',cabinetCount:12,drawerCount:6},
      {excludeOven:'yes',excludeRefrigerator:'yes',excludeCabinets:'yes',cabinetCount:0,drawerCount:0}
    ]}]
  }},record:{...record,service:'Moving Cleaning'}});
  const kitchenRows=movingKitchenSections.filter(s=>s.title.startsWith('Kitchen '));
  assert.equal(kitchenRows.length,2);
  assert.ok(kitchenRows[0].rows.some(([label,value])=>label==='Inside cabinets and drawers' && value==='12 cabinet doors and 6 drawers - empty before arrival'));
  assert.ok(kitchenRows[1].rows.every(([,value])=>value==='Excluded'));
  assert.doesNotMatch(JSON.stringify(movingKitchenSections),/per-kitchen|Moving Kitchen Pricing Version|Grease Base Price/);

  const residentialCabinetSections = buildSections({
    booking: {
      ...booking,
      estimate: {
        ...booking.estimate,
        units: [{ cabinets: "yes", cabinetCount: 12, drawerCount: 6, cabinetsEmpty: "yes" }]
      }
    },
    record
  });
  const residentialCabinetRows = residentialCabinetSections.flatMap((section) => section.rows || []);
  assert.ok(residentialCabinetRows.some(([label, value]) => label === "Cabinets Empty" && value === "Yes"),
    "Other residential records retain the cabinet-readiness answer when cabinet cleaning is selected");

  const pdf = await buildBookingConfirmationPdf({ booking, record });
  assert.equal(pdf.subarray(0, 4).toString("ascii"), "%PDF");
  assert.ok(pdf.length > 3000);

  const outputPath = process.env.BOOKING_PDF_TEST_OUTPUT;
  if (outputPath) {
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, pdf);
  }

  const emailRecord = {
    ...record,
    service: "Move-In Cleaning",
    subtotalBeforeTax: "$514.58",
    discountLabel: "FALL10 discount",
    discountAmount: "-$51.46",
    discountApplication: "before_tax",
    discountedSubtotalBeforeTax: "$463.12",
    salesTax: "$41.10",
    totalAmount: "$504.22",
    paidAmount: "$126.06",
    remainingAmount: "$378.16"
  };
  const emailBooking = {
    ...booking,
    service: "move",
    service_label: "Move-In Cleaning",
    estimate: {
      ...booking.estimate,
      agreementVersion: AGREEMENT_VERSION,
      buildupAdjustment: { amount: 138, amountCents: 13800, percentage: 60 },
      units: [{
        bedrooms: 1,
        fullBathrooms: 1,
        kitchens: 1,
        livingDining: "combined",
        baseItems: [
          { label: "Bedroom - move-in cleaning", amount: 73.48 },
          { label: "Full bathroom - move-in cleaning", amount: 73.48 },
          { label: "Kitchen package - move-in cleaning", amount: 137.77 },
          { label: "Combined living and dining area", amount: 91.85 }
        ],
        addOns: [{ label: "Interior window cleaning", amount: 0 }]
      }]
    }
  };
  assert.deepEqual(pricingRows(emailBooking, emailRecord), [
    ["Move-In Cleaning Service", "$376.58"],
    ["Buildup adjustment", "$138.00"]
  ]);
  const receiptPdf = await buildPaymentReceiptPdf({ booking: emailBooking, record: emailRecord });
  assert.equal(receiptPdf.subarray(0, 4).toString("ascii"), "%PDF");
  assert.ok(receiptPdf.length > 3000);
  const receiptOutputPath = process.env.PAYMENT_RECEIPT_PDF_TEST_OUTPUT;
  if (receiptOutputPath) {
    fs.mkdirSync(path.dirname(receiptOutputPath), { recursive: true });
    fs.writeFileSync(receiptOutputPath, receiptPdf);
  }
  const email = await buildCustomerEmail({
    record: emailRecord,
    booking: emailBooking,
    invoicePdf: receiptPdf,
    confirmationPdf: pdf,
    managementUrl: "https://www.imancleaningservice.com/manage-booking.html?token=test"
  });
  const decoded = Buffer.from(email.raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(email.subject, /Booking confirmed - IMAN Cleaning Service/);
  assert.match(decoded, /Iman-Cleaning-Booking-Record-BK-PDF-TEST\.pdf/);
  assert.match(decoded, /Iman-Cleaning-Payment-Receipt\.pdf/);
  assert.match(decoded, /Hi Amina,/);
  assert.match(decoded, /Appointment Details/);
  assert.match(decoded, /Estimated arrival time/);
  assert.match(decoded, /1 team member for up to 5 hours, or 2 team members for up to 2 hours 30 minutes/);
  assert.match(decoded, /https:\/\/www\.imancleaningservice\.com\/move-in-move-out-cleaning\.html/);
  assert.match(decoded, /View Move-In Cleaning Details &amp; Inclusions/);
  assert.match(decoded, /Your Payment Summary/);
  assert.ok(decoded.indexOf("Service subtotal") < decoded.indexOf("Fall Cleaning Discount"));
  assert.ok(decoded.indexOf("Fall Cleaning Discount") < decoded.indexOf("NY sales tax \(8\.875%\)"));
  assert.match(decoded, /Service subtotal: \$514\.58/);
  assert.doesNotMatch(decoded, /FALL10/);
  assert.match(decoded, /Fall Cleaning Discount: -\$51\.46/);
  assert.match(decoded, /Discounted subtotal: \$463\.12/);
  assert.match(decoded, /NY sales tax \(8\.875%\): \$41\.10/);
  assert.match(decoded, /Final service price: \$504\.22/);
  assert.match(decoded, /Deposit paid: -\$126\.06/);
  assert.match(decoded, /Remaining balance: \$378\.16/);
  assert.match(decoded, /Before Our Team Arrives/);
  assert.match(decoded, /Your booking covers only the services listed in your service details and attached booking record/);
  assert.match(decoded, /Any work outside that scope requires approval before it begins and may result in an additional charge/);
  assert.match(decoded, /Manage Your Appointment/);
  const notice = "Your booking record, payment receipt, and service agreement are attached for your reference.";
  assert.equal(decoded.split(notice).length - 1, 2, "Both plain text and HTML list the attachments");
  assert.equal(email.agreementPdfAttached, true);
  const attachments = decoded.split("--customer_payment_mixed\r\n")
    .filter(part => part.startsWith("Content-Type: application/pdf;"));
  assert.equal(attachments.length, 3);
  const agreement = fs.readFileSync(path.join(__dirname, "../assets/agreements", AGREEMENT_VERSION + ".pdf"));
  assert.equal(agreement.subarray(0, 5).toString(), "%PDF-");
  const article = fs.readFileSync(path.join(__dirname, "../agreement.html"), "utf8").match(/<article\b[\s\S]*?<\/article>/)[0];
  assert.ok(article.includes(`data-agreement-version="${AGREEMENT_VERSION}"`));
  const hash = data => createHash("sha256").update(data).digest("hex");
  assert.equal(hash(article.replace(/\s+/g, " ")), "14c14f626560126db9eda894ef20c99a9c4bf4b57aa964075300cc5a7a326134",
    "The online agreement changed. Refresh and verify the PDF before updating the fingerprints.");
  assert.equal(hash(agreement), "c87682086f773f4502b19c862890f29476144d71001d3bac2e0007d7403be3e5");
  for (const [filename, expected] of [
    ["Iman-Cleaning-Booking-Record-BK-PDF-TEST.pdf", pdf],
    ["Iman-Cleaning-Payment-Receipt.pdf", receiptPdf],
    ["IMAN-Service-Agreement.pdf", agreement]
  ]) {
    const part = attachments.find(value => value.includes(`Content-Disposition: attachment; filename="${filename}"`));
    assert.ok(part, filename);
    assert.match(part, /Content-Transfer-Encoding: base64/);
    const body = part.split("\r\n\r\n")[1];
    assert.ok(Buffer.from(body, "base64").equals(expected), filename);
  }
  const quoteRecord = { ...emailRecord, agreementVersion: AGREEMENT_VERSION };
  assert.equal((await buildCustomerEmail({ record: quoteRecord })).agreementPdfAttached, true);
  const legacyEmail = await buildCustomerEmail({ record: quoteRecord, booking, invoicePdf: receiptPdf, confirmationPdf: pdf });
  const legacyBody = Buffer.from(legacyEmail.raw, "base64url").toString();
  assert.equal(legacyEmail.agreementPdfAttached, false);
  assert.doesNotMatch(legacyBody, /IMAN-Service-Agreement\.pdf/);
  assert.match(legacyBody, /Your booking record and payment receipt are attached/);
  console.log("booking confirmation PDF tests passed");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
