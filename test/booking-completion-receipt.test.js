const assert = require("assert");
const fs = require("node:fs");
const path = require("node:path");
const { buildCompletionReceiptEmail, sendCompletionReceipt } = require("../api/booking/_completion-receipt");
const { buildFinalPaymentReceiptPdf, receiptAmounts } = require("../api/booking/_final-payment-receipt-pdf");

function booking() {
  return {
    id: "BK-FINAL-1",
    status: "Completed",
    client_name: "Carissa Soodeen",
    email: "carissa@example.com",
    service: "move_in",
    service_label: "Move-In Cleaning",
    schedule: "2026-10-26T14:00:00.000Z",
    estimate: {
      orderNumber: "19641590",
      subtotal: 514.58,
      discountedSubtotal: 463.12,
      tax: 41.10,
      total: 504.22,
      promoCode: "FALL10",
      promoDiscount: { label: "FALL10", amountCents: 5146, application: "before_tax" },
      payment: {
        paymentType: "deposit_25",
        status: "paid",
        totalCents: 50422,
        depositCents: 12606,
        paidCents: 50422,
        remainingCents: 0,
        completedPaymentAt: "2026-10-26T17:45:00.000Z",
        remaining: {
          status: "captured",
          amountCents: 37816,
          capturedAt: "2026-10-26T17:45:00.000Z",
          cardBrand: "mastercard",
          cardLast4: "7581"
        }
      }
    }
  };
}

(async () => {
  const current = booking();
  assert.deepEqual(receiptAmounts(current), {
    totalCents: 50422,
    subtotalCents: 51458,
    discountedSubtotalCents: 46312,
    taxCents: 4110,
    depositCents: 12606,
    finalPaymentCents: 37816,
    paidCents: 50422,
    discount: { amountCents: 5146, label: "Fall Cleaning Discount" }
  });

  const pdf = await buildFinalPaymentReceiptPdf({ booking: current });
  assert.ok(pdf.length > 2000);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  const email = buildCompletionReceiptEmail(current, pdf);
  assert.equal(email.subject, "Your final paid invoice");
  assert.match(email.text, /final paid invoice is attached/i);
  assert.doesNotMatch(email.text, /\$|booking reference|service subtotal|sales tax|remaining balance/i);
  const decoded = Buffer.from(email.raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(decoded, /Content-Type: application\/pdf/);
  assert.match(decoded, /IMAN-Cleaning-Final-Invoice-BK-FINAL-1\.pdf/);

  let sends=0;
  let state={status:'not_sent'};
  const claim=async()=>{
    if(state.status==='sent')return {claimed:false,receipt:{...state,status:'already_sent'}};
    state={status:'sending',claim:'test-claim'};
    return {claimed:true,booking:current,receipt:state};
  };
  const finish=async(id,token,result)=>{assert.equal(token,'test-claim');state=result;return result;};
  const sendEmail=async()=>{sends++;return {status:'sent',messageId:'EMAIL-final'};};
  const result=await sendCompletionReceipt({booking:current,claim,finish,sendEmail});
  assert.equal(result.status,'sent');assert.equal(result.emailMessageId,'EMAIL-final');
  const duplicate=await sendCompletionReceipt({booking:current,claim,finish,sendEmail});
  assert.equal(duplicate.status,'already_sent');assert.equal(sends,1);
  const held=await sendCompletionReceipt({booking:current,claim:async()=>({claimed:false,receipt:{status:'awaiting_additional_work'}}),sendEmail});
  assert.equal(held.status,'awaiting_additional_work');assert.equal(sends,1);
  console.log("Completion receipt tests passed: concise email, attached paid-in-full PDF, correct totals and duplicate prevention.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
