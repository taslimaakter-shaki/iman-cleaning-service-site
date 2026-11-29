const PDFDocument = require('pdfkit');
const store = require('./_additional-store');
const money = cents => `$${(cents / 100).toFixed(2)}`;
const safe = value => String(value ?? '').replace(/[\u2010-\u2015]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[^\x20-\x7e\n]/g, '');
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'long',day:'numeric',year:'numeric'}).format(new Date(value));

function context(booking, payments) {
  const payment = booking.estimate.payment;
  return {bookingId:booking.id, orderNumber:booking.estimate.orderNumber || booking.id,
    customer:booking.client_name || '', service:booking.service_label || booking.service || 'Cleaning service',
    serviceDate:booking.schedule,
    serviceTotalCents:Number(payment.totalCents ?? Math.round(booking.estimate.total*100)) + payments.filter(p=>p.source!=='original').reduce((n,p)=>n+p.capturedCents,0),
    collectedCents:payments.reduce((n,p)=>n+p.capturedCents,0),
    previousRefundsCents:payments.reduce((n,p)=>n+p.refundedCents,0)};
}

function receiptFor(operation) {
  const r=operation.receiptContext;
  if (!r || !['succeeded','partially_succeeded'].includes(operation.status)) throw new Error('A successful refund is required before sending its receipt.');
  const payments=operation.allocations.filter(p=>p.status==='succeeded');
  const amountCents=payments.reduce((n,p)=>n+p.amountCents,0);
  if (!amountCents || ![r.serviceTotalCents,r.collectedCents,r.previousRefundsCents].every(n=>Number.isSafeInteger(n)&&n>=0)
    || amountCents+r.previousRefundsCents>r.collectedCents) throw new Error('Refund receipt totals need review.');
  return {...r, number:`RF-${operation.id.toUpperCase()}`, issuedAt:operation.updatedAt,
    reason:operation.reason, amountCents, totalRefundedCents:r.previousRefundsCents+amountCents,
    netPaidCents:r.collectedCents-r.previousRefundsCents-amountCents, payments};
}

function message(r) {
  const first=String(r.customer || 'there').trim().split(/\s+/)[0];
  const paragraphs=[`Hi ${first},`,
    `We've issued a refund of ${money(r.amountCents)} (including tax) to your original payment method for booking ${r.orderNumber}.`,
    `Reason: ${r.reason}`,
    'Your refund receipt is attached for your records. It shows the amount refunded and your updated payment totals.',
    'Your bank may take several business days to display the credit. If the refund covers more than one original payment, you may see separate credits.',
    'If you have any questions, reply to this email or call us at 929-232-1930.',
    'Thank you for choosing us!\nIMAN Cleaning Service LLC\nwww.imancleaningservice.com'];
  const html=`<!doctype html><html><body style="margin:0;background:#f4f7f6;font-family:Arial,sans-serif;color:#243c40;line-height:1.6"><div style="max-width:640px;margin:0 auto;padding:24px"><div style="background:white;border:1px solid #dbe7e2;border-radius:16px;padding:30px">${paragraphs.slice(0,-2).map(p=>`<p>${escape(p).replace(/\n/g,'<br>')}</p>`).join('')}<p>If you have any questions, reply to this email or call us at <a href="tel:+19292321930" style="color:#0b6474"><strong>929-232-1930</strong></a>.</p><p>Thank you for choosing us!<br><strong>IMAN Cleaning Service LLC</strong><br><a href="https://www.imancleaningservice.com/" style="color:#0b6474">www.imancleaningservice.com</a></p></div></div></body></html>`;
  return {subject:`Your ${money(r.amountCents)} refund confirmation`,text:paragraphs.join('\n\n'),html};
}

function buildPdf(r) {
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({size:'LETTER',margin:45,bufferPages:true,info:{Title:`Refund receipt ${r.number}`,Author:'IMAN Cleaning Service LLC'}}),chunks=[];
    doc.on('data',c=>chunks.push(c));doc.on('error',reject);doc.on('end',()=>resolve(Buffer.concat(chunks)));
    const left=45,width=522,right=567,ink='#16363d',muted='#607579',teal='#0b7285',line='#d7e5e3',pale='#f2f8f7';
    let y=48;
    const text=(v,x,top,w,size=9,bold=false,color=ink,align='left')=>doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).fillColor(color).text(safe(v),x,top,{width:w,align,lineGap:2});
    const height=(v,w,size=9,bold=false)=>doc.font(bold?'Helvetica-Bold':'Helvetica').fontSize(size).heightOfString(safe(v),{width:w,lineGap:2});
    const brand=()=>{doc.rect(0,0,612,8).fill(teal);text('IMAN CLEANING SERVICE LLC',left,25,width,10,true);y=48;};
    const space=h=>{if(y+h>720){doc.addPage();brand();}};
    const title=(v,extra=0)=>{space(36+extra);y+=14;text(v,left,y,width,11,true);y+=22;};
    const row=(label,value,bold=false)=>{
      const h=Math.max(25,height(label,360)+12,height(value,120,9,bold)+12);space(h);
      if(bold)doc.rect(left,y,width,h).fill(pale);
      text(label,left+8,y+6,360,9,bold);text(value,right-128,y+6,120,9,bold,ink,'right');
      y+=h;doc.moveTo(left,y).lineTo(right,y).strokeColor(line).lineWidth(.5).stroke();
    };
    const info=(label,value,label2,value2)=>{
      const h=Math.max(39,height(value,243)+23,height(value2,243)+23);space(h);
      [ [label,value,left], [label2,value2,306] ].forEach(([k,v,x])=>{
        doc.rect(x,y,261,h).fillAndStroke(pale,line);text(k.toUpperCase(),x+9,y+6,243,7.2,true,teal);text(v,x+9,y+19,243);
      });y+=h;
    };
    brand();text('Refund Receipt',left,y,width,21,true);y+=34;
    doc.rect(left,y,width,46).fillAndStroke('#f1f7ec','#639b38');
    text('AMOUNT REFUNDED (INCLUDING TAX)',left+12,y+10,300,8,true,teal);text(money(r.amountCents),right-140,y+8,128,18,true,teal,'right');
    text('Refund issued to the original payment method',left+12,y+29,width-24,8,false,muted);y+=49;
    title('Refund Information');
    info('Customer',r.customer,'Order number',r.orderNumber);
    info('Service',r.service,'Refund date',date(r.issuedAt));
    info('Booking reference',r.bookingId,'Service date',date(r.serviceDate));
    const refHeight=height(r.number,width-18,8)+23;space(refHeight);doc.rect(left,y,width,refHeight).fillAndStroke(pale,line);
    text('REFUND RECEIPT NUMBER',left+9,y+6,width-18,7.2,true,teal);text(r.number,left+9,y+19,width-18,8);y+=refHeight;
    title('Payment Summary');
    row('Service total before this refund',money(r.serviceTotalCents));
    row('Total payments collected',money(r.collectedCents));
    if(r.previousRefundsCents)row('Previous refunds',`-${money(r.previousRefundsCents)}`);
    row('This refund (including tax)',`-${money(r.amountCents)}`,true);
    row('Total refunded',money(r.totalRefundedCents));
    row('Net amount paid after refunds',money(r.netPaidCents),true);
    title('Reason for Refund');
    const rh=height(r.reason,width-20)+18;space(rh);doc.rect(left,y,width,rh).fill(pale);text(r.reason,left+10,y+9,width-20);y+=rh;
    title('Refund Destination',45);
    r.payments.forEach(p=>{
      const label=`${p.label} - ${p.card}`,h=height(`Refund reference: ${p.refundId}`,width-16,8)+10;
      space(Math.max(25,height(label,360)+12)+h);
      row(label,money(p.amountCents));
      text(`Refund reference: ${p.refundId}`,left+8,y+5,width-16,8,false,muted);y+=h;
    });
    const note='No payment is due for this receipt. Your bank may take several business days to display the refund.';
    const nh=height(note,width,8)+18;space(nh);text(note,left,y+12,width,8,false,muted);
    const pages=doc.bufferedPageRange();for(let i=0;i<pages.count;i++){
      doc.switchToPage(i);doc.page.margins.bottom=0;doc.moveTo(left,750).lineTo(right,750).strokeColor(line).stroke();
      text(`IMAN Cleaning Service LLC | 929-232-1930 | www.imancleaningservice.com | Page ${i+1} of ${pages.count}`,left,760,width,7,false,muted,'center');
    }doc.end();
  });
}

function email(recipient,r,pdf) {
  if(!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient || ''))throw new Error('Customer email is missing or invalid.');
  const copy=message(r),ref=r.number.replace(/[^a-zA-Z0-9-]/g,''),mixed=`iman_refund_${ref}`,alt=`iman_refund_alt_${ref}`;
  const filename=`IMAN-Refund-Receipt-${ref}.pdf`;
  const lines=[`From: IMAN Cleaning Service LLC <${String(process.env.QUOTE_EMAIL_FROM||'Info@imancleaningservice.com').replace(/[\r\n]/g,'')}>`,`To: ${recipient}`,`Subject: ${copy.subject}`,`Message-ID: <refund-${ref}@imancleaningservice.com>`,'MIME-Version: 1.0',`Content-Type: multipart/mixed; boundary="${mixed}"`,'',`--${mixed}`,`Content-Type: multipart/alternative; boundary="${alt}"`,''];
  for(const[type,body]of[['plain',copy.text],['html',copy.html]])lines.push(`--${alt}`,`Content-Type: text/${type}; charset=UTF-8`,'Content-Transfer-Encoding: base64','',Buffer.from(body).toString('base64').match(/.{1,76}/g).join('\r\n'));
  lines.push(`--${alt}--`,'',`--${mixed}`,'Content-Type: application/pdf',`Content-Disposition: attachment; filename="${filename}"`,'Content-Transfer-Encoding: base64','',pdf.toString('base64').match(/.{1,76}/g).join('\r\n'),`--${mixed}--`,'');
  return {...copy,filename,raw:Buffer.from(lines.join('\r\n')).toString('base64url')};
}

async function notify(bookingId,operationId,{send=async raw=>{
  const {gmail}=require('../quote/_shared').getGoogleClients();
  return (await gmail.users.messages.send({userId:'me',requestBody:{raw}})).data.id || '';
}}={}) {
  const rpc=(operation,payload={})=>store.rpc('iman_partial_refund_notice',{p_booking_id:bookingId,p_id:operationId,p_operation:operation,p_payload:payload});
  const claim=await rpc('claim');
  if(!claim.claimed)return claim.operation;
  let prepared,result;
  try {prepared=email(claim.email,receiptFor(claim.operation),await buildPdf(receiptFor(claim.operation)));}
  catch {result={status:'failed',error:'The refund email could not be prepared. Check the customer email and retry the receipt.'};}
  if(prepared){
    try {result={status:'sent',messageId:await send(prepared.raw)};}
    catch {result={status:'uncertain',error:'Email delivery could not be confirmed. Check Sent mail before resending.'};}
  }
  return rpc('finish',{claim:claim.token,result});
}
module.exports={context,receiptFor,message,buildPdf,email,notify};
