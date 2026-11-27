const model = require('./_added-services-model');
const store = require('./_additional-store');
const { buildDocuments } = require('./_added-service-documents');
const safeHeader = value => String(value || '').replace(/[\r\n]/g,'');
const escape = value => String(value || '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function message(booking, order) {
  const total = model.totals(booking), first = String(booking.client_name || 'there').trim().split(/\s+/)[0];
  const paragraphs = [`Hi ${first},`,
    `We've added ${order.quote.pkg.serviceLabel} (${order.workHours} total work-hours) to your existing booking. The same team will continue directly into the added service, with no gap between services.`,
    `${model.money(order.amountCents)} has been authorized on your saved payment method. This is a temporary hold, not a payment. It will be charged when your booking is marked completed.`,
    `Updated booking total: ${model.money(total.total)}\nAlready paid: ${model.money(total.paid)}\nRemaining balance: ${model.money(total.remaining)} (includes the added service).`,
    'Your updated invoice and booking record are attached for your records.',
    'If you have any questions, reply to this email or call us at 929-232-1930.',
    'Thank you for choosing us!\nIMAN Cleaning Service LLC\nwww.imancleaningservice.com'];
  return { subject:'Your added service is confirmed', text:paragraphs.join('\n\n'),
    html:`<html><body style="font-family:Arial,sans-serif;color:#243c40;line-height:1.6">${paragraphs.map(p=>`<p>${escape(p).replace(/\n/g,'<br>')}</p>`).join('')}</body></html>`,
    sms:`IMAN Cleaning: ${order.quote.pkg.serviceLabel} (${order.workHours} work-hours) has been added to your booking. The team will continue immediately after the original work. ${model.money(order.amountCents)} is on hold, not charged, until completion. Questions? 929-232-1930.` };
}
function email(booking, order, documents) {
  const copy = message(booking, order), ref = safeHeader(order.id).replace(/[^a-zA-Z0-9-]/g,''), boundary=`iman_added_${ref}`, alt=`iman_added_alt_${ref}`;
  const lines=[`From: IMAN Cleaning Service LLC <${safeHeader(process.env.QUOTE_EMAIL_FROM || 'Info@imancleaningservice.com')}>`,`To: ${safeHeader(booking.email)}`,`Subject: ${copy.subject}`,`Message-ID: <added-${ref}@imancleaningservice.com>`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`,'',`--${boundary}`,`Content-Type: multipart/alternative; boundary="${alt}"`,''];
  for (const [type,body] of [['plain',copy.text],['html',copy.html]]) lines.push(`--${alt}`,`Content-Type: text/${type}; charset=UTF-8`,'Content-Transfer-Encoding: base64','',Buffer.from(body).toString('base64'));
  lines.push(`--${alt}--`,'');
  const bookingId = String(booking.id).replace(/[^a-zA-Z0-9_-]/g,'');
  for (const [name,pdf] of [[`IMAN-Updated-Invoice-${bookingId}.pdf`,documents.invoicePdf],[`IMAN-Booking-Record-${bookingId}.pdf`,documents.bookingPdf]]) lines.push(`--${boundary}`,'Content-Type: application/pdf',`Content-Disposition: attachment; filename="${name}"`,'Content-Transfer-Encoding: base64','',pdf.toString('base64').match(/.{1,76}/g).join('\r\n'));
  lines.push(`--${boundary}--`,'');
  return { ...copy, raw:Buffer.from(lines.join('\r\n')).toString('base64url') };
}
async function notify(booking, order) {
  const call = (operation,payload) => store.rpc('iman_added_service_transition',{p_booking_id:booking.id,p_id:order.id,p_operation:operation,p_payload:payload});
  for (const channel of ['email','sms']) {
    const claimed = await call('claim_notice',{channel});
    if (!claimed) continue;
    let result;
    if (channel === 'email') {
      if (!booking.email || /[\r\n]/.test(booking.email)) result={status:'skipped',error:'Customer email is missing or invalid.'};
      else {
        let prepared;
        try { prepared=email(booking,order,await buildDocuments(booking)); }
        catch { result={status:'failed',error:'The updated documents could not be prepared. Retry the missing confirmation.'}; }
        if (prepared) {
          try {
            const {gmail} = require('../quote/_shared').getGoogleClients();
            const sent=await gmail.users.messages.send({userId:'me',requestBody:{raw:prepared.raw}});
            result={status:'sent',messageId:sent.data.id || ''};
          } catch { result={status:'uncertain',error:'Check the email provider before resending; delivery could not be confirmed.'}; }
        }
      }
    } else {
      try { result=await require('./_notifications').sendCustomerSms(booking.phone,message(booking,order).sms); }
      catch { result={status:'uncertain',error:'Check the text provider before resending; delivery could not be confirmed.'}; }
      // The shared sender does not distinguish a definitive rejection from a
      // provider error after acceptance. Do not automatically repeat either.
      if (result.status === 'failed') result={status:'uncertain',error:'Check the text provider before resending; delivery could not be confirmed.'};
      if (result.status === 'not_configured') result={status:'failed',error:'Text delivery is not configured.'};
    }
    await call('finish_notice',{channel,result:{...result,updatedAt:new Date().toISOString()}});
  }
}
module.exports = {message,email,notify};
