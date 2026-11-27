const model = require('./_added-services-model');
const { receiptAmounts } = require('./_final-payment-receipt-pdf');
const { pricingRows, buildPaymentReceiptPdf } = require('./_payment-receipt-pdf');
const { buildBookingConfirmationPdf } = require('./_confirmation-pdf');
const { money } = model;

function summary(booking) {
  const original = receiptAmounts(booking), orders = model.confirmed(booking), totals = model.totals(booking);
  const addedAmounts = orders.map(order => receiptAmounts(model.serviceBooking(booking, order)));
  const addedSubtotal = addedAmounts.reduce((sum, amounts) => sum + amounts.subtotalCents, 0);
  const addedDiscountedSubtotal = addedAmounts.reduce((sum, amounts) => sum + amounts.discountedSubtotalCents, 0);
  const addedTax = addedAmounts.reduce((sum, amounts) => sum + amounts.taxCents, 0);
  const discounts = new Map();
  addedAmounts.forEach((amounts, index) => {
    if (!amounts.discount.amountCents) return;
    const percent = orders[index].quote.pkg.promoDiscount?.percent;
    const label = `Added service: ${amounts.discount.label}${percent ? ` (${percent}%)` : ''}`;
    discounts.set(label, (discounts.get(label) || 0) + amounts.discount.amountCents);
  });
  return { original, orders, totals, subtotal: original.subtotalCents + addedSubtotal,
    discountedSubtotal: original.discountedSubtotalCents + addedDiscountedSubtotal, tax: original.taxCents + addedTax,
    discountRows: [...discounts].map(([label, amount]) => [label, `-${money(amount)}`]),
    pricingRows: pricingRows(booking, {}).concat(...orders.map(order => pricingRows(model.serviceBooking(booking, order), {}).map(([label, value]) => [`Added: ${label}`, value]))) };
}
function invoiceData(booking) {
  const data = summary(booking), p = booking.estimate.payment, a = data.original;
  return { booking, record: {quoteId:booking.id, orderNumber:booking.estimate.orderNumber, paidAmount:money(data.totals.paid),
    totalAmount:money(data.totals.total), remainingAmount:money(data.totals.remaining), subtotalBeforeTax:money(data.subtotal),
    discountedSubtotalBeforeTax:a.discount.amountCents || a.arrivalDiscount?.amountCents || data.discountRows.length ? money(data.discountedSubtotal) : '',
    salesTax:money(data.tax), discountLabel:a.discount.label, discountAmount:a.discount.amountCents ? `-${money(a.discount.amountCents)}` : '',
    arrivalDiscountLabel:a.arrivalDiscount?.label, arrivalDiscountAmount:a.arrivalDiscount?.amountCents ? `-${money(a.arrivalDiscount.amountCents)}` : '',
    paymentType:'payment', paidAt:p.paidAt || p.depositPaidAt || booking.created_at,
    paymentMethod:p.cardLast4 ? `${p.cardBrand || 'Card'} ending in ${p.cardLast4}` : 'Saved card'},
    update: {paymentStatus:data.totals.remaining > 0 ? 'Partially paid' : 'Paid', pricingRows:data.pricingRows, discountRows:data.discountRows, paymentRows:[['Original service payments received',money(data.totals.originalPaid)],
      ...data.orders.map(o => [`Added ${o.quote.pkg.serviceLabel} - ${o.status === 'captured' ? 'paid' : o.status === 'authorized' && (!o.captureBefore || Date.parse(o.captureBefore)>Date.now()) ? 'on hold (not paid)' : 'payment pending'}`, money(o.amountCents)]),
      ['Total paid',money(data.totals.paid)],['Remaining balance',money(data.totals.remaining)]],
      note:'Card holds are not payments. The remaining balance includes the added service and is collected when the booking is marked Completed. The added work follows the original work immediately, with no gap between services.'} };
}
async function buildDocuments(booking) {
  const invoice = invoiceData(booking);
  const [invoicePdf, bookingPdf] = await Promise.all([buildPaymentReceiptPdf(invoice), buildBookingConfirmationPdf({booking,record:invoice.record})]);
  return {invoicePdf, bookingPdf};
}
module.exports = {summary, invoiceData, buildDocuments};
