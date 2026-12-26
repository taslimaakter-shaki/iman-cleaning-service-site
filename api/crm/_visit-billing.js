const crypto = require("node:crypto");
const { fail } = require("../booking/_additional-store");
const { automaticBalanceCollection } = require("../booking/_payments");
const { active } = require("../booking/_added-services-model");
const { invoiceDetails } = require("../booking/_visit-invoice");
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
    invoiceDetails:invoiceDetails(booking.estimate, row.snapshot),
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
    visitRevision:{previousTotalCents:original.total, totalCents:revised.total,
      invoiceDetails:invoiceDetails(e, row.snapshot)}};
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

module.exports = {plan, orderFor, reprice, checkHold};
