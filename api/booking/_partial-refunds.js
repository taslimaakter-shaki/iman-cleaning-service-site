// Refunds preserve the completed service and the original payment history.
const terminal = new Set(['succeeded', 'failed', 'partially_succeeded']);
const entries = booking => booking?.estimate?.partialRefunds || [];
const reserved = status => !['failed', 'canceled'].includes(status);
function summary(booking) {
  let refundedCents = 0, pendingCents = 0;
  for (const operation of entries(booking)) for (const part of operation.allocations || []) {
    if (part.status === 'succeeded') refundedCents += part.amountCents;
    else if (part.refundId && reserved(part.status)) pendingCents += part.amountCents;
  }
  return { refundedCents, pendingCents, inProgress: entries(booking).some(o => !terminal.has(o.status)) };
}
function assertCanStart(booking) {
  const fail = message => { throw Object.assign(new Error(message), {statusCode:409}); };
  if (booking?.status !== 'Completed') fail('Complete the service and collect its payment before issuing a partial refund.');
  const e = booking.estimate || {}, p = e.payment || {};
  if (p.provider === 'external') fail('This booking was paid externally. Refund through the original payment method.');
  if (e.cancellation?.cancelledAt || e.rescheduling?.cancellationOperation || ['refunded','partially_refunded','deposit_retained'].includes(p.status)) fail('This booking has a cancellation payment to review.');
  const total = Number(p.totalCents ?? Math.round(Number(e.total || 0)*100));
  if (!['paid','captured','fully_paid'].includes(p.status) || Number(p.remainingCents || 0) > 0
    || !Number.isSafeInteger(total) || total < 1 || !Number.isSafeInteger(p.paidCents) || p.paidCents < total) fail('Collect the full booking payment before issuing a partial refund.');
  if ((e.addedServices || []).some(o => !['captured','canceled','refunded'].includes(o.status))) fail('Collect all added-service payments before issuing a partial refund.');
  if (summary(booking).inProgress) fail('Check the existing refund before starting another one.');
}
module.exports = {entries, reserved, terminal, summary, assertCanStart};
