const { cleanText, normalizePhoneNumber, trySendFormSubmissionNotification } = require("./_form-notifications");
const { sendOwnerEmail } = require("./booking/_reschedule-notifications");

const CRM_URL = "https://www.imancleaningservice.com/crm.html";
const CUSTOM_QUOTE = "Customer requested a custom quote for a cleaning that exceeds one day.";

// Accept only the contact form's own fields. In particular, a posted URL,
// recipient override or alternative phone field must never steer an alert.
function websiteCallbackFields(fields) {
  const value = (key, limit) => typeof fields[key] === "string" ? cleanText(fields[key], limit) : "";
  // Older pages and the residential custom quote still post two fields.
  const first = value("First Name", 80);
  const last = value("Last Name", 80);
  const name = (Object.hasOwn(fields, "Full Name") ? value("Full Name", 160)
    : (first && last && [first, last].join(" "))).replace(/\s+/g, " ");
  const phone = value("Phone Number", 21);
  const zip = value("ZIP Code", 6);
  if (!name || !/^\d{5}$/.test(zip) || !/^[0-9()+. -]{10,20}$/.test(phone) || !normalizePhoneNumber(phone)) {
    return null;
  }
  return {
    "Full Name": name, "Phone Number": phone, "ZIP Code": zip,
    "Email Address": value("Email Address", 160).replace(/[\r\n]/g, ""),
    "How can we help?": value("How can we help?", 1200)
  };
}

async function notifyCallbackOwner(fields, { voice = false, summaryLines = [] } = {}) {
  const customQuote = Array.isArray(summaryLines) && summaryLines.includes(CUSTOM_QUOTE);
  const summary = voice
    ? "The caller asked the AI receptionist for a callback when a representative is available."
    : (customQuote ? CUSTOM_QUOTE : "The customer requested a phone call through the website.");
  const message = {
    subject: "IMAN - New callback request",
    text: [
      "Phone call request", summary,
      "Name: " + fields["Full Name"],
      "Callback number: " + fields["Phone Number"],
      "ZIP code: " + fields["ZIP Code"],
      fields["Email Address"] && "Email: " + fields["Email Address"],
      fields["How can we help?"] && (voice ? "Reason for calling: " : "Message: ") + fields["How can we help?"],
      voice && "CRM: " + CRM_URL
    ].filter(Boolean).join("\n")
  };
  const [email, sms] = await Promise.allSettled([
    sendOwnerEmail(message),
    trySendFormSubmissionNotification({
      source: "Phone call request", eventLabel: "submitted", fields, voice,
      summaryLines: [summary], pageUrl: voice ? CRM_URL : "https://www.imancleaningservice.com/contact.html"
    })
  ]);
  const sent = result => result.status === "fulfilled" && result.value?.status === "sent";
  if (!sent(email) || !sent(sms)) {
    console.warn("Callback owner notification incomplete", { voice, emailSent: sent(email), smsSent: sent(sms) });
  }
  return sent(email) || sent(sms);
}

module.exports = { websiteCallbackFields, notifyCallbackOwner };
