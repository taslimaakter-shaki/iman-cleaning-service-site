const { cleanText } = require("./_shared");
const { buildFinalPaymentReceiptPdf } = require("./_final-payment-receipt-pdf");

function base64Url(value) {
  return Buffer.from(value).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function encodeMimeWord(value) {
  return `=?UTF-8?B?${Buffer.from(String(value || ""), "utf8").toString("base64")}?=`;
}

function escapeHtml(value) {
  return String(value || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function firstName(value) {
  return cleanText(value, 100).split(/\s+/)[0] || "there";
}

function safeAttachmentName(value) {
  return String(value || "receipt").replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80);
}

function buildCompletionReceiptEmail(booking, receiptPdf, workPdf = null, { reference, paymentNote } = {}) {
  if (!booking?.email || /[\r\n]/.test(booking.email)) return null;
  const from = (process.env.QUOTE_EMAIL_FROM || "Info@imancleaningservice.com").replace(/[\r\n]/g, "");
  const name = firstName(booking.client_name);
  const subject = workPdf ? "Your final paid invoice and work summary" : "Your final paid invoice";
  const invoiceCopy = workPdf
    ? "We’ve attached your final paid invoice and work summary. The summary shows when our team clocked in and out, any breaks, and a room-by-room checklist."
    : require("./_added-services-model").confirmed(booking).length || reference
      ? "Your final paid invoice is attached and includes your original cleaning service and the additional work."
      : "Your final paid invoice is attached for your records.";
  const intro = [
    "Thank you for choosing IMAN Cleaning Service. Your cleaning is complete, and we’ve received your final payment.",
    reference && "Your payment for the additional work has also been processed.",
    paymentNote, invoiceCopy
  ].filter(Boolean);
  const concern = "https://www.imancleaningservice.com/service-concern";
  const guarantee = "100% Satisfaction Guarantee";
  const issue = "If we missed an area included in your cleaning plan or didn’t clean it thoroughly, please";
  const deadline = "within 24 hours of service completion";
  const remedy = "We’ll arrange a complimentary reclean of qualifying areas as soon as possible.";
  const exclusions = (workPdf ? "Your work summary explains why any tasks were left unfinished. " : "") +
    "The guarantee doesn’t cover a return visit for tasks we couldn’t complete because of restricted access or unsafe conditions, or for tasks you and our team agreed to leave out.";
  const closing = "We appreciate your trust and look forward to cleaning for you again.";
  const text = [
    "Hi " + name + ",", ...intro, guarantee,
    issue + " call 929-232-1930 or report a concern online " + deadline + ".\n" + concern,
    remedy, exclusions, closing, "Warm regards,\nIMAN Cleaning Service LLC\nwww.imancleaningservice.com"
  ].join("\n\n");
  const html = [
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>',
    '<body style="margin:0;background:#f3f7f6;font:16px/1.55 Arial,sans-serif;color:#213f43">',
    '<div style="max-width:590px;margin:auto;padding:20px 10px">',
    '<div style="background:#fff;border:1px solid #dbe7e5;border-top:5px solid #076775;border-radius:14px;padding:22px 24px">',
    '<div style="font-size:16px;font-weight:bold;color:#076775;margin-bottom:22px">IMAN Cleaning Service LLC</div>',
    '<p>Hi ' + escapeHtml(name) + ',</p>',
    ...intro.map(line => '<p>' + escapeHtml(line) + '</p>'),
    '<div style="padding:17px 18px;background:#edf7f1;border-radius:10px;margin:22px 0">',
    '<h2 style="color:#155942;margin:0 0 8px;font-size:18px">' + guarantee + '</h2>',
    issue + ' <a style="color:#076775" href="' + concern + '">report a concern</a> or call ',
    '<a style="color:#076775;white-space:nowrap" href="tel:+19292321930">929-232-1930</a> <strong>' + deadline + '</strong>. ',
    remedy, '<p style="margin:12px 0 0">' + exclusions + '</p></div><p>' + closing + '</p>',
    '<p style="margin-bottom:0">Warm regards,<br><strong>IMAN Cleaning Service LLC</strong><br>',
    '<a style="color:#076775" href="https://www.imancleaningservice.com/">www.imancleaningservice.com</a></p>',
    '</div></div></body></html>'
  ].join("");
  const boundary = "iman_completion_receipt_mixed";
  const altBoundary = "iman_completion_receipt_alt";
  const suffix = safeAttachmentName(booking.id) + ".pdf";
  const filename = (reference ? "IMAN-Combined-Invoice-" : "IMAN-Cleaning-Final-Invoice-") + suffix;
  const files = [[filename, receiptPdf]];
  if (workPdf) files.push(["IMAN-Work-Summary-" + suffix, workPdf]);
  const encode = value => Buffer.from(value).toString("base64").match(/.{1,76}/g).join("\r\n");
  const lines = [
    "From: " + encodeMimeWord("IMAN Cleaning Service LLC") + " <" + from + ">",
    "To: " + booking.email, "Subject: " + encodeMimeWord(subject),
    ...(reference ? ["Message-ID: <combined-" + String(reference).replace(/[^a-zA-Z0-9_-]/g,"") + "@imancleaningservice.com>"] : []),
    "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="' + boundary + '"', "",
    "--" + boundary, 'Content-Type: multipart/alternative; boundary="' + altBoundary + '"', ""
  ];
  for (const [type,body] of [["plain",text],["html",html]]) {
    lines.push("--" + altBoundary, "Content-Type: text/" + type + "; charset=UTF-8",
      "Content-Transfer-Encoding: base64", "", encode(body));
  }
  lines.push("--" + altBoundary + "--", "");
  for (const [file,bytes] of files) {
    lines.push("--" + boundary, 'Content-Type: application/pdf; name="' + file + '"',
      'Content-Disposition: attachment; filename="' + file + '"',
      "Content-Transfer-Encoding: base64", "", encode(bytes), "");
  }
  lines.push("--" + boundary + "--", "");
  return { raw: base64Url(lines.join("\r\n")), subject, text, html, filename };
}

async function sendCompletionReceiptEmail(booking) {
  if (booking?.status !== "Completed") return { status: "skipped", error: "Mark the booking Completed before sending a final invoice." };
  if (!booking.email || /[\r\n]/.test(booking.email)) return { status: "skipped", messageId: "", error: "Customer email is missing." };
  let email;
  try {
    const pdf = await buildFinalPaymentReceiptPdf({ booking });
    const workPdf = await require("./_work-summary").attachment(booking);
    email = buildCompletionReceiptEmail(booking, pdf, workPdf);
  } catch (error) {
    return { status: "failed", error: cleanText(error.message, 300) };
  }
  try {
    const { gmail } = require("../quote/_shared").getGoogleClients();
    const sent = await gmail.users.messages.send({ userId: "me", requestBody: { raw: email.raw } });
    return { status: "sent", messageId: sent.data.id || "", error: "" };
  } catch (error) {
    return { status: "uncertain", messageId: "", error: "Delivery could not be confirmed. Check the email provider before resending." };
  }
}

const store = require("./_additional-store");
async function sendCompletionReceipt({ booking, abandonAdditionalWork = false,
  claim = (id, abandon) => store.rpc('iman_completion_invoice_claim', {p_booking_id:id, p_abandon:abandon}),
  finish = (id, token, result) => store.rpc('iman_completion_invoice_finish', {p_booking_id:id,p_claim:token,p_result:result}),
  sendEmail = sendCompletionReceiptEmail }) {
  if (!booking?.id) throw Object.assign(new Error("Booking could not be found."), { statusCode: 404 });
  const claimed = await claim(booking.id, abandonAdditionalWork);
  if (!claimed.claimed) return claimed.receipt;
  let result;
  try { result = await sendEmail(claimed.booking); }
  catch { result = {status:'uncertain',error:'Delivery could not be confirmed. Check the email provider before resending.'}; }
  const receipt = await finish(booking.id, claimed.receipt.claim, {
    status: result.status, emailMessageId: cleanText(result.messageId,160), error: cleanText(result.error,300)
  });
  return {...receipt, sent:receipt.status === 'sent'};
}

module.exports = { buildCompletionReceiptEmail, sendCompletionReceipt, sendCompletionReceiptEmail };
