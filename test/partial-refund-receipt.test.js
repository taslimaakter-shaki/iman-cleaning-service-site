const assert=require('node:assert/strict');
const fs=require('node:fs');
const receipt=require('../api/booking/_partial-refund-receipt');
const operation={id:'12345678-1234-1234-1234-123456789abc',status:'succeeded',updatedAt:'2026-11-29T15:00:00Z',
  amountCents:10000,reason:'Adjustment for an area that needed more attention.',
  receiptContext:{bookingId:'BK-PREVIEW',orderNumber:'PREVIEW',customer:'Camilla Preview',service:'Deep Cleaning Service',serviceDate:'2026-11-28T15:00:00Z',serviceTotalCents:63000,collectedCents:63000,previousRefundsCents:0},
  allocations:[{status:'succeeded',label:'Original service balance',card:'Visa ending in 4242',amountCents:10000,refundId:'re_preview_only'}]};
(async()=>{
  const r=receipt.receiptFor(operation);
  assert.equal(r.netPaidCents,53000);assert.equal(r.totalRefundedCents,10000);
  const mixed=structuredClone(operation);mixed.status='partially_succeeded';mixed.receiptContext.previousRefundsCents=5000;
  mixed.allocations.push({status:'failed',amountCents:2000});
  const partial=receipt.receiptFor(mixed);assert.equal(partial.amountCents,10000);assert.equal(partial.netPaidCents,48000);
  assert.throws(()=>receipt.receiptFor({...operation,status:'pending'}),/successful refund/);
  assert.throws(()=>receipt.receiptFor({...operation,status:'failed'}),/successful refund/);
  assert.throws(()=>receipt.receiptFor({...operation,receiptContext:{...r,previousRefundsCents:60000}}),/totals/);
  const m=receipt.message(r);assert.match(m.subject,/\$100.00/);assert.match(m.text,/Hi Camilla,/);assert.match(m.text,/Reason: Adjustment/);assert.match(m.text,/refund receipt is attached/);
  const escaped=receipt.message({...r,customer:'<img>',reason:'<script>Bad</script>'});assert(!escaped.html.includes('<script>'));assert(escaped.html.includes('&lt;script&gt;'));
  const pdf=await receipt.buildPdf(r);assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  const email=receipt.email('preview@example.test',r,pdf),raw=Buffer.from(email.raw,'base64url').toString();
  assert.match(raw,/Content-Type: application\/pdf/);assert.match(raw,/Content-Disposition: attachment; filename="IMAN-Refund-Receipt-/);
  assert(raw.includes(pdf.toString('base64').slice(0,70)));assert.match(raw,/Message-ID: <refund-RF-/);
  assert.throws(()=>receipt.email('bad@example.test\r\nBcc: other@example.test',r,pdf),/invalid/);
  fs.writeFileSync('/tmp/iman-partial-refund-receipt-preview.pdf',pdf);
  fs.writeFileSync('/tmp/iman-partial-refund-email-preview.html',email.html);
  fs.writeFileSync('/tmp/iman-partial-refund-email-preview.txt',email.text);
  fs.writeFileSync('/tmp/iman-partial-refund-receipt-long.pdf',await receipt.buildPdf({...r,customer:'Very long customer name '.repeat(4),reason:'Customer requested an adjustment for cleaning details that needed more attention. '.repeat(6),payments:[...r.payments,...r.payments,...r.payments]}));
  console.log('Refund receipt: confirmed amounts only, prior refunds, net totals, customer email copy, escaped HTML, attached PDF and header protection passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
