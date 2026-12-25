const crypto = require("node:crypto");
const { fail } = require("../booking/_additional-store");
const { automaticBalanceCollection } = require("../booking/_payments");
const { active, money } = require("../booking/_added-services-model");
const { authorize } = require("./_added-services");
const { fingerprint } = require("./_visit-pricing");

// The only source of amounts is the immutable, server-priced proposal.
// Never add the revised total to the deposit or to the existing balance hold.
function plan(booking, row) {
  const { original, revised } = row.snapshot.comparison;
  const change = revised.total - original.total;
  const e = booking.estimate, p = e.payment || {};
  const paid = Number(p.paidCents ?? p.depositCents ?? 0);
  if (row.payment_failed) return "declined";
  if (!row.snapshot.revisedPackage || !Number.isSafeInteger(change) ||
      !Number.isSafeInteger(paid) || paid < 0 || active(booking).length ||
      e.rescheduling?.cancellationOperation || e.rescheduling?.priceRefunds?.length ||
      ["pending","processing","declining"].includes(e.rescheduling?.request?.status) ||
      !["Confirmed","Cleaner assigned","In progress"].includes(booking.status)) return "office";
  if (!change) return "same";
  if (change < 0) {
    // A refund or a fully paid authorization requires a different workflow.
    if (revised.total <= paid || !automaticBalanceCollection(booking) ||
        !["pending","authorized"].includes(p.remaining?.status || "pending") ||
        Number(p.remainingCents ?? original.total - paid) !== original.total - paid) return "office";
    return "reduce";
  }
  if (change < 50 || p.provider === "external" || !p.stripeCustomerId || !p.paymentMethodId ||
      revised.minutes < original.minutes || revised.tax < original.tax ||
      revised.tax - original.tax > change || revised.cleaners !== original.cleaners) return "office";
  return "hold";
}

function orderFor(booking, row) {
  const { original, revised } = row.snapshot.comparison;
  const amountCents = revised.total - original.total;
  const durationHours = (revised.minutes - original.minutes) / 60;
  const tax = revised.tax - original.tax;
  const payment = booking.estimate.payment;
  // Net adjustment, including the difference in discounts and sales tax.
  // Keep original line items and the first PaymentIntent intact.
  const pkg = { serviceLabel:"Visit adjustment", price:amountCents / 100,
    subtotal:(amountCents - tax) / 100, tax:tax / 100 };
  return { id:crypto.randomUUID(), kind:"visit_revision", status:"authorizing",
    createdAt:new Date().toISOString(), amountCents, durationHours,
    workHours:durationHours * revised.cleaners, quote:{serviceKey:booking.service, pkg, priorities:[]},
    stripeCustomerId:payment.stripeCustomerId, paymentMethodId:payment.paymentMethodId };
}

function reprice(booking, row) {
  const { comparison:{original,revised}, revisedPackage, pets } = row.snapshot;
  const e = booking.estimate, p = e.payment || {};
  const remainingCents = revised.total - Number(p.paidCents ?? p.depositCents ?? 0);
  const payment = {...p, totalCents:revised.total,
    ...(p.cleaningPriceCents == null ? {} : {cleaningPriceCents:revised.total})};
  if (revised.total < original.total) {
    payment.remainingCents = remainingCents;
    if (p.remaining) payment.remaining = {...p.remaining,
      ...(p.remaining.status === "authorized" ? {authorizedCents:p.remaining.amountCents} : {}),
      amountCents:remainingCents};
  }
  const estimate = {...e, ...revisedPackage, low:revised.total / 100, high:revised.total / 100,
    eligibility:{...e.eligibility, ...pets}, payment,
    visitRevision:{previousTotalCents:original.total, totalCents:revised.total}};
  if (e.calendarReservationHours != null) {
    estimate.calendarReservationHours = Math.max(estimate.teamHours,
      Number(e.calendarReservationHours) + (revised.minutes - original.minutes) / 60);
  }
  return { estimate, version:fingerprint({...booking,estimate}) };
}

async function checkHold(booking, row, call) {
  const order = active(booking).find(x => x.kind === "visit_revision" && x.id === row.order_id);
  if (!order || order.status !== "authorizing" || row.status !== "processing" ||
      row.version !== fingerprint(booking) ||
      order.amountCents !== row.snapshot.comparison.revised.total - row.snapshot.comparison.original.total) {
    throw fail("The booking changed. Contact the office to verify the hold.");
  }
  // Save provider results together with the decision, never as two independent writes.
  const patch = await authorize(booking, order, {call, save:(_b, _o, values) => values});
  if (patch.status === "authorization_failed") return {operation:"declined", patch, orderId:order.id};
  if (patch.status !== "authorized") throw fail("Check the authorization with the office.");
  const estimate = {...booking.estimate,
    teamHours:row.snapshot.comparison.revised.minutes / 60,
    addedServices:booking.estimate.addedServices.map(o => o.id === order.id ? {...o,...patch} : o)};
  return {operation:"authorized", patch, orderId:order.id, version:fingerprint({...booking,estimate})};
}

function invoiceData(booking, row) {
  const invoice = require("../booking/_added-service-documents").invoiceData(booking);
  const {original, revised} = row.snapshot.comparison;
  const difference = revised.total - original.total;
  if (invoice.record.totalAmount !== money(revised.total)) throw fail("Review the updated invoice total.");
  const hours = Math.floor(revised.minutes / 60), minutes = revised.minutes % 60;
  invoice.update.workTime = [hours && (hours + (hours === 1 ? " hour" : " hours")), minutes && (minutes + " min")].filter(Boolean).join(" ");
  invoice.update.approvedAt = row.decided_at;
  invoice.update.paymentRows = [
    ["Payments received",invoice.record.paidAmount],
    ...(difference > 0 ? [["Temporary hold on the increase",money(difference)]] : []),
    [difference > 0 ? "Remaining balance including the hold" : "Remaining balance",invoice.record.remainingAmount]
  ];
  invoice.update.revisionRows = [
    ["Original cleaning total", money(original.total)],
    ["Approved change", (difference < 0 ? "-" : difference > 0 ? "+" : "") + money(Math.abs(difference))],
    ["Revised total including tax and discounts", money(revised.total)]
  ];
  return invoice;
}

async function sendInvoice(booking, row, deliver) {
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(booking.email || "")) return "skipped";
  const {buildPaymentReceiptPdf} = require("../booking/_payment-receipt-pdf");
  const invoice = invoiceData(booking, row);
  const pdf = await buildPaymentReceiptPdf(invoice);
  const {original, revised} = row.snapshot.comparison;
  const amount = revised.total - original.total;
  const copy = "Thank you for approving your revised cleaning quote. Your updated total is " +
    money(revised.total) + " including tax and applicable discounts, for " + invoice.update.workTime + " of work. " +
    (amount > 0 ? "We placed a temporary hold of " + money(amount) +
      " on your saved card. We will collect this amount when the visit is completed." :
      amount < 0 ? "We reduced your remaining balance by " + money(-amount) + "." : "Your payment amount is unchanged.") +
    "\r\n\r\nYour updated invoice is attached.\r\n\r\nIMAN Cleaning Service LLC";
  const ref = String(booking.id).replace(/[^\w-]/g,"");
  const boundary = "visit-" + row.version;
  const raw = Buffer.from(["To: " + booking.email, "Subject: Your revised cleaning quote and updated invoice",
    "Message-ID: <visit-" + row.version + "@imancleaningservice.com>", "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + boundary + '"', "", "--" + boundary,
    "Content-Type: text/plain; charset=UTF-8", "", copy, "", "--" + boundary,
    "Content-Type: application/pdf", 'Content-Disposition: attachment; filename="IMAN-Updated-Invoice-' + ref + '.pdf"',
    "Content-Transfer-Encoding: base64", "", pdf.toString("base64").match(/.{1,76}/g).join("\r\n"),
    "--" + boundary + "--", ""].join("\r\n")).toString("base64url");
  try {
    if (deliver) await deliver({booking, raw, pdf, invoice});
    else await require("../quote/_shared").getGoogleClients().gmail.users.messages.send({userId:"me",requestBody:{raw}});
    return "sent";
  } catch { return "uncertain"; }
}

module.exports = {plan, orderFor, reprice, checkHold, sendInvoice, invoiceData};
