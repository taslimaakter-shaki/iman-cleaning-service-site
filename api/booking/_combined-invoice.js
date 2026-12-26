const PDFDocument = require('pdfkit');
const { receiptAmounts, renderInvoice } = require('./_final-payment-receipt-pdf');
const { approvedDetails } = require('./_visit-invoice');
const { pricingRows } = require('./_payment-receipt-pdf');
const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const safe = value => String(value ?? '').replace(/×/g, 'x').replace(/[\u2010-\u2015]/g, '-').replace(/[^\x20-\x7e]/g, '');
const escape = value => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function invoiceAmounts(booking, orders) {
  const original = receiptAmounts(booking), payment = booking.estimate?.payment || {};
  if (booking.status !== 'Completed' || !original.totalCents || Number(payment.paidCents) < original.totalCents || !Number.isFinite(Number(payment.paidCents)) || Number(payment.remainingCents || 0) > 0) throw new Error('The original service must be completed and paid in full before invoicing.');
  if (!orders.length || orders.some(o => o.booking_id !== booking.id || o.status !== 'paid' || !o.paid_at || !Number.isSafeInteger(o.amount_cents) || o.amount_cents <= 0)) throw new Error('Only confirmed additional-work payments can appear on a paid invoice.');
  if (new Set(orders.map(o => o.id)).size !== orders.length) throw new Error('Duplicate additional-work payment.');
  const addedServices = require('./_added-services-model').confirmed(booking);
  if (addedServices.some(order => order.status !== 'captured')) throw new Error('Collect all added-service payments before issuing a paid invoice.');
  const additions = orders.map(o => {
    // Rates are tax-inclusive. Round each charge separately, as originally paid.
    const beforeTax = Math.round(o.amount_cents / 1.08875);
    return { order: o, beforeTax, tax: o.amount_cents - beforeTax, total: o.amount_cents };
  });
  return { original, additions, ...(addedServices.length ? {addedServices} : {}),
    total: original.totalCents + additions.reduce((s, a) => s + a.total, 0) + addedServices.reduce((s,o)=>s+o.amountCents,0),
    tax: original.taxCents + additions.reduce((s, a) => s + a.tax, 0) + addedServices.reduce((s,o)=>s+Math.round(o.quote.pkg.tax*100),0) };
}

function buildCombinedInvoicePdf({ booking, orders }) {
  const amounts = invoiceAmounts(booking, orders);
  const services = amounts.addedServices || [];
  return approvedDetails(booking, services).then(visit => visit
    ? renderInvoice(booking, services, visit, amounts.additions)
    : renderCombinedInvoice(booking, orders, amounts));
}

function renderCombinedInvoice(booking, orders, amounts) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({size:'LETTER', margin:45, bufferPages:true, info:{Title:`Combined Paid Invoice ${safe(booking.id)}`, Author:'IMAN Cleaning Service LLC'}}), chunks=[];
    doc.on('data', c => chunks.push(c)); doc.on('error', reject); doc.on('end', () => resolve(Buffer.concat(chunks)));
    const left=45, width=522, right=567, ink='#16363d', teal='#0b7285', line='#d7e5e3';
    const brand=()=>{doc.rect(0,0,612,8).fill(teal);doc.font('Helvetica-Bold').fontSize(10).fillColor(ink).text('IMAN CLEANING SERVICE LLC',left,25);doc.y=51;};
    const space=h=>{if(doc.y+h>724){doc.addPage();brand();}};
    const title=t=>{space(30);doc.y+=10;doc.font('Helvetica-Bold').fontSize(11).fillColor(ink).text(t,left,doc.y);doc.y+=5;};
    const row=(label,value,bold=false)=>{
      doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(9);
      const h=Math.max(24,doc.heightOfString(safe(label),{width:385})+12,doc.heightOfString(safe(value),{width:106})+12); space(h);
      const y=doc.y; if(bold)doc.rect(left,y,width,h).fill('#f2f8f7');
      doc.fillColor(ink).text(safe(label),left+8,y+6,{width:385});doc.text(safe(value),right-114,y+6,{width:106,align:'right'});
      doc.moveTo(left,y+h).lineTo(right,y+h).strokeColor(line).stroke();doc.y=y+h;
    };
    const charge=(label,before,tax,total,details='')=>{
      doc.font('Helvetica').fontSize(9);const h=Math.max(30,doc.heightOfString(safe(label),{width:255})+14)+(details?26:0);space(h);
      const y=doc.y;doc.fillColor(ink).text(safe(label),left+8,y+7,{width:255});
      [before,tax,total].forEach((v,i)=>doc.text(money(v),left+280+i*78,y+7,{width:70,align:'right'}));
      if(details)doc.fontSize(8).fillColor('#607579').text(safe(details),left+8,y+h-26,{width:width-16});
      doc.moveTo(left,y+h).lineTo(right,y+h).strokeColor(line).stroke();doc.y=y+h;
    };
    brand();doc.font('Helvetica-Bold').fontSize(21).text('Combined Paid Invoice',left,doc.y);
    doc.font('Helvetica').fontSize(10).fillColor('#607579').text('Original cleaning service and additional work');doc.y+=12;
    row('TOTAL PAID',money(amounts.total),true);row('Payment status','Paid in full');
    title('Invoice Information');row('Customer',booking.client_name);row('Order number',booking.estimate?.orderNumber||booking.id);row('Booking reference',booking.id);
    const latest=orders[orders.length-1];
    row('Invoice date',new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'numeric',year:'numeric'}).format(new Date(latest.paid_at)));
    if(latest.card_last4)row('Payment method',`${latest.card_brand||'Card'} ending in ${latest.card_last4}`);
    title('Service Charges');
    space(24);const head=doc.y;doc.rect(left,head,width,24).fill(teal);doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
    doc.text('Description',left+8,head+7);['Before tax','Sales tax','Total'].forEach((v,i)=>doc.text(v,left+280+i*78,head+7,{width:70,align:'right'}));doc.y=head+24;
    const label=booking.service_label||booking.service||'Cleaning';
    charge(/service$/i.test(label)?label:`${label} Service`,amounts.original.totalCents-amounts.original.taxCents,amounts.original.taxCents,amounts.original.totalCents);
    (amounts.addedServices || []).forEach(order => charge(`Added ${order.quote.pkg.serviceLabel}`,order.amountCents-Math.round(order.quote.pkg.tax*100),Math.round(order.quote.pkg.tax*100),order.amountCents));
    amounts.additions.forEach((a,i)=>charge(orders.length>1?`Additional cleaning ${i+1}`:'Additional cleaning',a.beforeTax,a.tax,a.total,
      `${a.order.team_members} worker${a.order.team_members===1?'':'s'} x ${Number((a.order.total_minutes/60/a.order.team_members).toFixed(2))} hours per worker x ${money(a.order.hourly_rate_cents||8000)} per hour (tax included)`));
    row('Combined total',money(amounts.total),true);
    space(29);doc.font('Helvetica').fontSize(8).fillColor('#607579').text(`Includes NY sales tax (8.875%): ${money(amounts.tax)}. Tax is rounded separately for each payment.`,left,doc.y+7,{width});doc.y+=8;
    const addedSummary=amounts.addedServices ? require('./_added-service-documents').summary(booking) : null;
    const details=addedSummary ? addedSummary.pricingRows : pricingRows(booking,{});
    if(details.length>1){title(addedSummary ? 'Service Details (before tax)' : 'Original Service Details (before tax)');details.forEach(([k,v])=>row(k,v));
      (addedSummary?.discountRows || []).forEach(([k,v])=>row(k,v));
      if(amounts.original.discount.amountCents)row(amounts.original.discount.label,'-'+money(amounts.original.discount.amountCents));
      if(amounts.original.arrivalDiscount)row(amounts.original.arrivalDiscount.label,'-'+money(amounts.original.arrivalDiscount.amountCents));}
    title('Payment History');
    if(booking.estimate.payment.paymentType==='deposit_25' && amounts.original.depositCents>0){
      row('Original booking deposit',money(amounts.original.depositCents));row('Original service balance payment',money(amounts.original.totalCents-amounts.original.depositCents));
    } else row('Original service payment',money(amounts.original.totalCents));
    (amounts.addedServices || []).forEach(order => row(`Added ${order.quote.pkg.serviceLabel} payment`,money(order.amountCents)));
    orders.forEach((o,i)=>row(orders.length>1?`Additional-work payment ${i+1}`:'Additional-work payment',money(o.amount_cents)));
    row('Total paid',money(amounts.total),true);row('Balance due','$0.00',true);
    const range=doc.bufferedPageRange();for(let i=0;i<range.count;i++){doc.switchToPage(i);doc.page.margins.bottom=0;doc.font('Helvetica').fontSize(7).fillColor('#607579').text(`IMAN Cleaning Service LLC | 929-232-1930 | www.imancleaningservice.com | Page ${i+1} of ${range.count}`,left,765,{width,align:'center'});}
    doc.end();
  });
}

function buildCombinedInvoiceEmail(booking, pdf, reference) {
  const first=String(booking.client_name||'there').trim().split(/\s+/)[0];
  const subject='Your final paid invoice';
  const paragraphs=[`Hi ${first},`,'Your cleaning service is complete, and your final payment has been processed.',
    'Your payment for the additional work has also been processed. Your final paid invoice includes both your original cleaning service and the additional work and is attached for your records.',
    'If you have any questions, reply to this email or call us at 929-232-1930.',
    'Thank you for choosing us!\nIMAN Cleaning Service LLC\nwww.imancleaningservice.com'];
  const text=paragraphs.join('\n\n');
  const html=`<html><body style="font-family:Arial,sans-serif;color:#243c40;line-height:1.6"><p>Hi ${escape(first)},</p><p>${paragraphs[1]}</p><p>${paragraphs[2]}</p><p>If you have any questions, reply to this email or call us at <a href="tel:+19292321930"><strong>929-232-1930</strong></a>.</p><p>Thank you for choosing us!<br><strong>IMAN Cleaning Service LLC</strong><br><a href="https://www.imancleaningservice.com/">www.imancleaningservice.com</a></p></body></html>`;
  const ref=String(reference).replace(/[^a-zA-Z0-9_-]/g,''), mixed=`iman_combined_${ref}`, alt=`iman_combined_alt_${ref}`;
  const filename=`IMAN-Combined-Invoice-${String(booking.id).replace(/[^a-zA-Z0-9_-]/g,'')}.pdf`;
  const lines=[`From: IMAN Cleaning Service LLC <${String(process.env.QUOTE_EMAIL_FROM||'Info@imancleaningservice.com').replace(/[\r\n]/g,'')}>`,`To: ${booking.email}`,`Subject: ${subject}`,`Message-ID: <combined-${ref}@imancleaningservice.com>`,'MIME-Version: 1.0',`Content-Type: multipart/mixed; boundary="${mixed}"`,'',`--${mixed}`,`Content-Type: multipart/alternative; boundary="${alt}"`,''];
  for(const [type,body] of [['plain',text],['html',html]])lines.push(`--${alt}`,`Content-Type: text/${type}; charset=UTF-8`,'Content-Transfer-Encoding: base64','',Buffer.from(body).toString('base64'));
  lines.push(`--${alt}--`,'',`--${mixed}`,'Content-Type: application/pdf',`Content-Disposition: attachment; filename="${filename}"`,'Content-Transfer-Encoding: base64','',pdf.toString('base64').match(/.{1,76}/g).join('\r\n'),`--${mixed}--`,'');
  return {subject,text,html,filename,raw:Buffer.from(lines.join('\r\n')).toString('base64url')};
}

async function sendCombinedInvoice(notice) {
  const snapshot=notice.snapshot;
  let booking=snapshot.invoice_booking, orders=snapshot.invoice_orders;
  // Compatibility for a receipt queued before this release, never for a new invoice.
  if(!booking){booking=await require('./_shared').getBooking(snapshot.booking_id);orders=await require('./_additional-store').request(`iman_additional_work_orders?booking_id=eq.${encodeURIComponent(snapshot.booking_id)}&status=eq.paid&order=created_at.asc,id.asc`);}
  if(!booking?.email || /[\r\n]/.test(booking.email))return {status:'skipped',error:'Customer email is missing or invalid.'};
  let email;
  try { email=buildCombinedInvoiceEmail(booking,await buildCombinedInvoicePdf({booking,orders}),`${notice.order_id}-${notice.revision}`); }
  catch(error){return {status:'failed',error:error.message};}
  const {gmail}=require('../quote/_shared').getGoogleClients();
  // Provider uncertainty propagates to the existing atomic notice queue; no blind resend.
  const sent=await gmail.users.messages.send({userId:'me',requestBody:{raw:email.raw}});
  return {status:'sent',messageId:sent.data.id||''};
}
module.exports={invoiceAmounts,buildCombinedInvoicePdf,buildCombinedInvoiceEmail,sendCombinedInvoice};
