// Added services have their own quote and PaymentIntent. Never rewrite the
// original quote, deposit, or balance PaymentIntent to include a second charge.
const active = booking => (booking?.estimate?.addedServices || []).filter(order => !['canceled', 'refunded'].includes(order.status));
const confirmed = booking => active(booking).filter(order => order.confirmedAt);
const cents = value => Math.round(Number(value || 0) * 100);
const money = value => `$${(value / 100).toFixed(2)}`;
function totals(booking) {
  const payment = booking?.estimate?.payment || {};
  const orders = confirmed(booking);
  const original = Number(payment.totalCents ?? cents(booking?.estimate?.total));
  const originalPaid = Number(payment.paidCents ?? payment.depositCents ?? 0);
  const added = orders.reduce((sum, o) => sum + o.amountCents, 0);
  const paid = originalPaid + orders.filter(o => o.status === 'captured').reduce((sum, o) => sum + o.amountCents, 0);
  const held = orders.filter(o => o.status === 'authorized' && (!o.captureBefore || Date.parse(o.captureBefore) > Date.now())).reduce((sum, o) => sum + o.amountCents, 0);
  return { original, originalPaid, added, total: original + added, paid, held, remaining: Math.max(0, original + added - paid) };
}
function originalBooking(booking) {
  return { ...booking, estimate: { ...booking.estimate, ...booking.estimate?.addedServicesBase } };
}
function serviceBooking(booking, order) {
  return { ...booking, service: order.quote.serviceKey, service_label: order.quote.pkg.serviceLabel,
    addons: order.quote.priorities, estimate: { ...order.quote.pkg, eligibility: order.quote.eligibility,
      units: order.quote.pkg.units || [], customerNotes: order.quote.notes, subtotal: order.quote.pkg.subtotal,
      total: order.quote.pkg.price, payment: {} } };
}
// Staff timing is contiguous. The protected calendar extension remains after
// the entire visit; it never becomes a gap between services.
function timeline(booking) {
  let offset = Number(booking.estimate?.addedServicesBase?.teamHours ?? booking.estimate?.teamHours ?? 2);
  return confirmed(booking).map(order => {
    const startOffsetHours = offset;
    offset += order.durationHours;
    return { id: order.id, startOffsetHours, endOffsetHours: offset };
  });
}
module.exports = { active, confirmed, totals, originalBooking, serviceBooking, timeline, cents, money };
