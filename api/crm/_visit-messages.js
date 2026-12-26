const escapeHtml = value => String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");

function greetingFor(clientName) {
  const first = String(clientName || "").trim().split(/\s+/)[0];
  return "Hi " + (/^\p{L}[\p{L}\p{M}'’.\-]{0,79}$/u.test(first) ? first : "there") + ",";
}

// The review page alone receives the walkthrough, pricing and payment details.
function buildMessages(link, clientName) {
  const greeting = greetingFor(clientName);
  const sms = greeting + " our team has completed the initial walkthrough and prepared a few recommendations for your cleaning. " +
    "Please review your options and confirm whether you'd like to proceed with the recommended cleaning plan or your original booking. " +
    "Your original plan stays in effect until you approve a change.\n\n" +
    link + "\n\nThank you for choosing IMAN Cleaning Service!";
  const subject = "Your Cleaning Plan – Ready for Review";
  const paragraphs = [
    greeting,
    "Following our initial walkthrough, our team has prepared a few recommendations to help deliver the best possible cleaning experience.",
    "Please take a moment to review your options and confirm your preferred cleaning plan. You are welcome to approve the recommended plan or continue with your original booking.",
    "Your original plan stays in effect until you approve a change.",
    "We appreciate your trust in us and look forward to taking care of your home.",
    "Warm regards,\nIMAN Cleaning Service LLC"
  ];
  return {sms, ...composeEmail(subject, paragraphs, link)};
}

function buildAcknowledgment(clientName) {
  const greeting = greetingFor(clientName);
  const sms = greeting + " thank you for approving the recommended cleaning plan. " +
    "We'll email your final invoice after your cleaning is complete.\n\nIMAN Cleaning Service";
  const email = composeEmail("Your cleaning plan is confirmed", [
    greeting,
    "Thank you for approving the recommended cleaning plan. Our team will follow the updated plan for your visit.",
    "We’ll email your final invoice after your cleaning is complete.",
    "Warm regards,\nIMAN Cleaning Service LLC"
  ]);
  return { ...email, sms };
}

function composeEmail(subject, paragraphs, link, action = "Review My Cleaning Plan") {
  const text = (link ? [...paragraphs, action + "\n" + link] : paragraphs).join("\n\n");
  const button = link ? `<a href="${escapeHtml(link)}" style="display:block;background:#006873;border-radius:10px;padding:13px 10px;text-align:center;color:white;font-weight:bold;text-decoration:none">${action}</a>` : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f4f8f7;font:16px/1.5 Arial,sans-serif;color:#28494e">
<div style="max-width:480px;margin:0 auto;padding:20px 10px">
  <div style="background:#fff;border:1px solid #dbe8e5;border-radius:16px;overflow:hidden">
    <div style="padding:16px 22px;background:#073f49;color:#fff;font-size:15px"><strong style="letter-spacing:1px">IMAN</strong> Cleaning Service LLC</div>
    <div style="padding:22px">
      ${paragraphs.map(p => '<p style="margin:0 0 16px">' + escapeHtml(p).replace(/\n/g,"<br>") + '</p>').join("\n")}
      ${button}
    </div>
  </div>
</div></body></html>`;
  return {subject,text,html};
}

function rawEmail(to, from, {subject, text, html}, messageId) {
  const boundary = "iman_visit_review";
  const part = (type, content) => [
    "--" + boundary, 'Content-Type: text/' + type + '; charset="UTF-8"', "Content-Transfer-Encoding: base64", "",
    Buffer.from(content.replace(/\r?\n/g,"\r\n")).toString("base64").match(/.{1,76}/g).join("\r\n")
  ];
  return Buffer.from([
    "From: IMAN Cleaning Service LLC <" + from + ">", "To: " + to,
    ...(messageId ? ["Message-ID: <" + messageId + "@imancleaningservice.com>"] : []),
    "Subject: =?UTF-8?B?" + Buffer.from(subject).toString("base64") + "?=", "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="' + boundary + '"', "",
    ...part("plain",text), ...part("html",html), "--" + boundary + "--", ""
  ].join("\r\n")).toString("base64url");
}

async function sendEmail(to, messages, messageId, deliver) {
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(to || "")) return false;
  const google = deliver ? null : require("../quote/_shared").getGoogleClients();
  const raw = rawEmail(to, google ? google.config.emailFrom : "office@example.test", messages, messageId);
  if (deliver) await deliver(raw);
  else await google.gmail.users.messages.send({userId:"me",requestBody:{raw}});
  return true;
}

async function sendAcknowledgment(booking, version, deliver, deliverSms) {
  const message = buildAcknowledgment(booking.client_name);
  const [email, sms] = await Promise.allSettled([
    sendEmail(booking.email, message, "visit-" + version,
      deliver && (raw => deliver({booking, raw, ...message}))),
    sendText(booking.phone, message.sms, deliverSms)
  ]);
  return {
    email: email.status === "rejected" ? "uncertain" : email.value ? "sent" : "skipped",
    sms: sms.status === "rejected" ? "uncertain" : sms.value
  };
}

async function sendLeaderDecision(booking, row, email, deliver) {
  const approved = row.status === "approved";
  const heading = approved ? "Customer approved the recommended plan" : "Customer kept the original plan";
  const when = new Intl.DateTimeFormat("en-US", {timeZone:"America/New_York",month:"short",day:"numeric",
    hour:"numeric",minute:"2-digit"}).format(new Date(booking.schedule));
  const message = composeEmail(heading, [
    "The customer " + (approved ? "approved the recommended cleaning plan" : "chose to keep the original cleaning plan") +
      " for the " + when + " visit (New York time).",
    approved ? "Follow the updated cleaning instructions and work time in Staff Desk." :
      "Keep the original work time and check Staff Desk for the customer’s priorities.",
    "IMAN Cleaning Service LLC"
  ], "https://www.imancleaningservice.com/staff-desk?taskId=" + encodeURIComponent(booking.id) + "&visit=1", "Open visit in Staff Desk");
  return sendEmail(email, message, "plan-decision-" + row.version,
    deliver && (raw => deliver({email,raw,...message})));
}

async function sendText(phone, body, deliverSms) {
  if (!String(phone || "").trim()) return "skipped";
  const send = deliverSms || require("../booking/_notifications").sendCustomerSms;
  const result = await send(phone,body);
  return ["sent","skipped"].includes(result.status) ? result.status : "failed";
}

async function notify({phone, email:recipient, client_name}, token) {
  const link = "https://www.imancleaningservice.com/visit-quote.html#" + token;
  const messages = buildMessages(link,client_name);
  const [sms, email] = await Promise.allSettled([
    sendText(phone, messages.sms), sendEmail(recipient, messages)
  ]);
  if (sms.value === "sent" && email.value) return "both";
  return sms.value === "sent" ? "sms" : email.value ? "email" : "failed";
}

module.exports = {buildMessages, notify, sendAcknowledgment, sendLeaderDecision};
