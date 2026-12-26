const assert = require("node:assert/strict");
const { PDFDocument, decodePDFRawStream } = require("pdf-lib");
const sample = require("../scripts/visit-quote-sample");
const { prepare } = require("../api/crm/_visit-pricing");
const { orderFor, reprice } = require("../api/crm/_visit-billing");
const { applyPromotion, PROMOTIONS } = require("../api/booking/_promo");
const { buildFinalPaymentReceiptPdf } = require("../api/booking/_final-payment-receipt-pdf");
const { buildCombinedInvoicePdf } = require("../api/booking/_combined-invoice");
const db = require("../api/booking/_additional-store");

async function pages(bytes) {
  const pdf = await PDFDocument.load(bytes);
  return pdf.getPages().map(page => {
    const commands = Buffer.from(decodePDFRawStream(page.node.Contents()).decode()).toString();
    return [...commands.matchAll(/<([A-Fa-f0-9]+)>/g)].map(m => Buffer.from(m[1], "hex").toString("latin1")).join("");
  });
}

function completed(booking, edits) {
  const proposal = prepare(booking, edits);
  const { original, revised } = proposal.comparison;
  if (revised.total > original.total) {
    const order = orderFor(booking, proposal);
    booking.estimate.addedServices = [{...order, status:"captured", confirmedAt:booking.schedule}];
  } else {
    booking.estimate = reprice(booking, proposal).estimate;
  }
  booking.status = "Completed";
  const payment = booking.estimate.payment;
  payment.paidCents = payment.totalCents;
  payment.remainingCents = 0;
  return proposal.snapshot;
}

const invoice = async booking => pages(await buildFinalPaymentReceiptPdf({booking}));
(async () => {
  const booking = sample();
  const pets = {"0/propertyHasPets":"yes","0/petsSecured":"yes","0/propertyPetCount":"1","0/propertyPetType":"cats"};
  const snapshot = completed(booking, {...pets,"0/bedrooms":"2","0/bedrooms:2/clutter":"low","0/bedrooms:2/dust":"none"});
  const result = await invoice(booking);
  assert.equal(result.length, 2);
  const [summary, details] = result;
  assert.match(summary, /TOTAL PAID\$462\.00/);
  assert.match(summary, /see page 2\)\+\$102\.00/);
  assert.doesNotMatch(summary, /Pet fee|Bedroom cleaning|Visit adjustment/);
  for (const text of ["Approved Cleaning Changes","1 bedroom to 2 bedrooms","+$80.00","Pet fee","1 cat",
    "+$22.00","+$93.69","+$8.31","+$102.00","45 min longer","Page 2 of 2"]) assert.ok(details.includes(text), text);
  assert.doesNotMatch(details, /Please start|paymentIntent|stripe|oven|full bathroom|secured/i);

  const combined = await pages(await buildCombinedInvoicePdf({booking, orders:[{
    id:"additional", booking_id:booking.id, status:"paid", paid_at:booking.schedule,
    amount_cents:8000, total_minutes:60, team_members:1, hourly_rate_cents:8000
  }]}));
  assert.equal(combined.length, 2);
  assert.match(combined[0], /TOTAL PAID\$542\.00/);
  assert.match(combined[1], /Bedroom cleaning.*Additional cleaning.*\$80\.00/);

  const order = booking.estimate.addedServices[0];
  order.status = "authorized";
  assert.throws(() => buildFinalPaymentReceiptPdf({booking}), /Collect all/);
  order.status = "canceled";
  assert.equal((await invoice(booking)).length, 1);
  order.status = "captured";
  delete order.invoiceDetails;
  const request = db.request;
  try {
    db.request = async path => {
      assert.match(path, /booking_id=eq.sample-deep&status=eq.approved/);
      return [{order_id:order.id, snapshot}];
    };
    assert.deepEqual(await invoice(booking), result);
    db.request = async () => [{order_id:"different-order",snapshot}];
    assert.equal((await invoice(booking)).length, 1);
  } finally { db.request = request; }

  const discounted = sample();
  discounted.estimate = applyPromotion(discounted.estimate, PROMOTIONS.RETURNING5);
  discounted.estimate.payment.totalCents = discounted.estimate.priceCents;
  completed(discounted, {"0/kitchens:1/grease":"some"});
  const [, price] = await invoice(discounted);
  for (const text of ["Kitchen grease","Light to Moderate","+$108.88","Discount savings","-$5.45","+$103.43"]) {
    assert.ok(price.includes(text), text);
  }
  const move = sample("move");
  completed(move, {"0/k0/excludeKitchenItems":"yes","0/k0/excludeCabinets":"yes"});
  const [, reduction] = await invoice(move);
  assert.match(reduction, /cabinet doors.*Removed.*-\$30\.00/);
  const floors = sample("deep", 2);
  completed(floors, {"1/kitchens:1/grease":"some"});
  const [, kitchen] = await invoice(floors);
  assert.match(kitchen, /Second floor - Dirt, buildup and grease cleaning/);
  assert.doesNotMatch(kitchen, /Ground floor/);
  const same = sample();
  completed(same, {...pets,"0/propertyPetType":"other","0/propertyOtherPetType":"Bird","0/propertySheddingPetCount":"0"});
  assert.match((await invoice(same))[1], /TOTAL CHANGE\$0\.00.*Bird/);
  console.log("Approved walkthrough invoice pages, tax, discounts, reductions, legacy approvals and combined payments passed.");
})().catch(error => { console.error(error); process.exitCode = 1; });
