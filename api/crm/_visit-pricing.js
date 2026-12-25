const crypto = require("node:crypto");
const { calculateResidentialQuoteBundle, assertResidentialDayFits } = require("../booking/_shared");
const { unitsFor, unitLabel } = require("../booking/_document-details");
const { visitUnit } = require("../booking/_cleaner-pdf");
const { applyPromotion, PROMOTIONS } = require("../booking/_promo");
const { applyArrivalDiscount, arrivalPreferenceForKey } = require("../booking/_arrival-preference");
const { applyRecurringDiscount } = require("../booking/_recurring-discount");
const { applyFixedDiscount } = require("../booking/_discount");
const { assertMinimumTotal } = require("../booking/_minimum-total");
const { totals, active } = require("../booking/_added-services-model");
const { fail } = require("../booking/_additional-store");
const model = require("../../booking-conditions");
const moving = require("../../booking-moving-kitchens");
const answers = require("../../visit-answers");

const hash = value => crypto.createHash("sha256").update(JSON.stringify(value, (_, v) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)).digest("hex");
const unsupported = () => Object.assign(
  fail("This booking needs an office review. Use the cleaner PDF and keep the booked time and price."),
  {code:"NON_EDITABLE_QUOTE"});
// Instant Quote saves the same fixed-dollar adjustment under both names.
// A separately priced custom job or rush fee needs the office's own quote.
function supportedPricing(e) {
  const fixed = e.manualDiscount;
  if (e.customQuotePricing && (!fixed || hash(e.customQuotePricing) !== hash(fixed))) return false;
  return !fixed || (Number.isSafeInteger(fixed.amountCents) && fixed.amountCents >= 0 &&
    !fixed.rushFeeCents && !fixed.percent && (!fixed.discountApplication || fixed.discountApplication === "after_tax"));
}
const eligible = booking => {
  const e = booking?.estimate;
  return ["deep","move","post","recurring"].includes(booking?.service) &&
    e?.eligibility?.roomConditionVersion === model.VERSION && !e.secondVisitSchedule &&
    supportedPricing(e) && active(booking).every(x => x.kind === "visit_revision") && unitsFor(e).length > 0 &&
    (booking.service !== "move" || e.eligibility.movingKitchenPricingVersion === moving.VERSION);
};

function inputs(booking) {
  if (!eligible(booking) || active(booking).length || booking.estimate.visitRevision) throw unsupported();
  const { estimate:e, service } = booking;
  const units = unitsFor(e).map(unit => {
    const selected = visitUnit(unit);
    selected.roomConditions = model.reconcile(selected, service);
    return selected;
  });
  return { service, units, labels:units.map((_, i) => unitLabel(e, i)),
    flags:answers.pick(e.eligibility, ["hazards","moldCleaningRequested"]),
    pets:answers.pick(e.eligibility, answers.petKeys) };
}

// The original price, appointment and customer must still match at submission
// and decision time. Clock activity and unrelated CRM notes do not invalidate a link.
function fingerprint(booking) {
  const e = booking.estimate || {};
  return hash([booking.id, booking.schedule, booking.service, booking.address, booking.client_name,
    booking.phone, booking.email, e.eligibility, e.units, e.total, e.teamHours, e.payment?.totalCents,
    e.recurringDiscount, e.promoDiscount, e.arrivalDiscount, e.manualDiscount, e.secondVisitSchedule,
    active(booking).filter(x => x.kind !== "visit_revision" || x.confirmedAt).map(x => x.id)]);
}

// Use the same checks as opening the walkthrough, including the original
// total and duration. Unexpected errors must never bypass the walkthrough.
function editable(booking) {
  if (!eligible(booking)) return false;
  try { prepare(booking); return true; }
  catch (error) {
    if (error.code === "NON_EDITABLE_QUOTE") return false;
    throw error;
  }
}

function calculate(booking, result) {
  const e = booking.estimate;
  if (result.errors.length) throw fail("Complete this answer first — " + result.errors[0], 400);
  const eligibility = { ...e.eligibility, ...result.pets };
  let pkg = calculateResidentialQuoteBundle(result.units, booking.service, eligibility);
  // Use checkout's order of operations and the discounts on this booking only.
  // The recurring offer is also saved as promoDiscount, so apply it just once.
  if (e.manualDiscount?.amountCents) pkg = applyFixedDiscount(pkg, e.manualDiscount);
  if (!e.recurringDiscount && e.promoDiscount?.amountCents) {
    const promotion = PROMOTIONS[e.promoDiscount.code];
    if (!promotion || !(e.promoDiscount.percent > 0 && e.promoDiscount.percent <= 100)) throw unsupported();
    pkg = applyPromotion(pkg, { ...promotion, percent:e.promoDiscount.percent });
  }
  if (e.recurringDiscount) pkg = applyRecurringDiscount(pkg, e.recurringDiscount);
  if (e.arrivalDiscount?.amountCents) {
    const preference = arrivalPreferenceForKey(e.arrivalPreference?.key, pkg.teamHours);
    const percent = e.arrivalDiscount.percent ?? preference.percent;
    if (!(percent > 0 && percent <= 100)) throw unsupported();
    pkg = applyArrivalDiscount(pkg, { ...preference, percent });
  }
  assertMinimumTotal(pkg.priceCents, pkg.serviceKey);
  return pkg;
}

function summary(pkg, labels) {
  const items = pkg.units.flatMap((unit, i) => [...unit.baseItems, ...unit.addOns]
    .filter(item => item.preTaxAmount || item.amount)
    .map(item => ({ label:[labels.length > 1 && labels[i], item.label, item.description].filter(Boolean).join(" · "),
      cents:Math.round(item.preTaxAmount * 100) })));
  const subtotal = pkg.subtotalCents, total = pkg.priceCents, tax = pkg.taxCents;
  return { items, subtotal, tax, total, discount:subtotal + tax - total,
    minutes: Math.round(pkg.teamHours * 60), cleaners:pkg.cleanerCount };
}

function prepare(booking, edits = {}) {
  const seed = inputs(booking);
  const before = answers.build(seed);
  let original;
  try { original = calculate(booking, before); } catch { throw unsupported(); }
  // Never silently replace a legacy price, duration or an office override.
  if (original.priceCents !== totals(booking).original ||
      Math.round(original.teamHours * 60) !== Math.round(booking.estimate.teamHours * 60)) throw unsupported();
  if (!edits || Array.isArray(edits) || typeof edits !== "object" ||
      Object.values(edits).some(v => typeof v !== "string" || v.length > 80)) throw fail("Invalid answers.", 400);
  const after = answers.build(seed, edits);
  const visible = new Set(after.fields.map(f => f.id));
  if (Object.keys(edits).some(key => !visible.has(key))) throw fail("Refresh and check the current questions.", 400);
  const revised = calculate(booking, after);
  assertResidentialDayFits(revised, booking.estimate.eligibility.serviceZip);
  const changes = answers.changes(before, after);
  const comparison = { original:summary(original, seed.labels), revised:summary(revised, seed.labels), changes,
    grease:after.fields.some(f => f.kind === "grease" && ["some","heavy"].includes(f.answer)) };
  if (!changes.length && hash(comparison.original) !== hash(comparison.revised)) throw unsupported();
  const version = fingerprint(booking);
  return { seed, version, comparison, digest:hash([version, comparison, edits]),
    snapshot:{ comparison, edits, seed, units:revised.units.map(visitUnit), pets:after.pets, revisedPackage:revised } };
}

function effective(booking, row) {
  if (!row || row.version !== fingerprint(booking)) return booking;
  if (row.status === "kept" && row.priorities) {
    return { ...booking, addons:[...(Array.isArray(booking.addons) ? booking.addons : []), row.priorities] };
  }
  if (row.status !== "approved") return booking;
  const { units, pets, comparison:{ revised } } = row.snapshot;
  return { ...booking, estimate:{ ...booking.estimate, units, teamHours:revised.minutes / 60,
    eligibility:{...booking.estimate.eligibility, ...pets} } };
}
module.exports = { hash, prepare, fingerprint, eligible, editable, effective };
