const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PDFDocument, decodePDFRawStream } = require("pdf-lib");
const { AGREEMENT_VERSION } = require("../api/booking/_inspection-policy");
const { serviceAgreementPdf } = require("../api/booking/_service-agreement-pdf");
const original = fs.readFileSync(`assets/agreements/${AGREEMENT_VERSION}.pdf`);

const messages = [];
const agreementAcceptance = {
  version: AGREEMENT_VERSION, signedName: "Taylor Example",
  customerAcceptedAt: "2026-12-25T02:03:04.000Z", serverRecordedAt: "2026-12-25T02:05:08.000Z"
};
const estimate = { agreementAcceptance, orderNumber: "TEST-BOOKING" };
const booking = { id: "BK-TEST", client_name: "Billing Name", status: "Confirmed", estimate };
delete process.env.TWILIO_ACCOUNT_SID;
global.fetch = async () => { throw new Error("Network disabled in agreement tests"); };
require("../api/booking/_notifications").sendCustomerSms = async () => ({ status: "skipped" });
require("../api/booking/_shared").getBooking = async () => booking;
require("../api/quote/_shared").getGoogleClients = () => ({
  drive: { files: { create: async () => ({ data: { id: "mock" } }) } },
  gmail: { users: { messages: { send: async ({ requestBody }) => {
    messages.push(Buffer.from(requestBody.raw, "base64url").toString());
    return { data: { id: "mock" } };
  } } } }
});
const { sendPaymentRecordForSession } = require("../api/quote/_payment-record");

async function emailedAgreement(metadata) {
  messages.length = 0;
  const session = {
    id: "cs_mock", created: 1800000000, amount_total: 15000, payment_status: "paid",
    customer_details: { email: "customer@example.test", name: "Billing Name" },
    metadata: { agreement_version: AGREEMENT_VERSION, agreement_accepted: "true", ...metadata }
  };
  await sendPaymentRecordForSession({ session, siteUrl: "https://example.test", secretKey: "mock" });
  assert.equal(messages.length, 2);
  assert.doesNotMatch(messages[0], /IMAN-Service-Agreement\.pdf/);
  const attachment = messages[1].split("--customer_payment_mixed").find(part => part.includes('filename="IMAN-Service-Agreement.pdf"'));
  assert.ok(attachment);
  return Buffer.from(attachment.split("\r\n\r\n")[1], "base64");
}

async function signatureText(bytes) {
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getPageCount(), 17);
  const streams = pdf.getPages().at(-1).node.Contents();
  const commands = Buffer.from(decodePDFRawStream(streams.lookup(streams.size() - 1)).decode()).toString();
  return [...commands.matchAll(/<([A-F0-9]+)> Tj/g)].map(match => Buffer.from(match[1], "hex").toString("latin1"));
}

(async () => {
  const instant = await emailedAgreement({ booking_id: booking.id, agreement_signed_name: agreementAcceptance.signedName,
    agreement_accepted_at: agreementAcceptance.serverRecordedAt });
  assert.deepEqual(await signatureText(instant),
    ["ELECTRONIC SIGNATURE", "Taylor Example", "Signed on December 24, 2026 at 9:03:04 PM EST"]);
  const custom = await emailedAgreement({ agreement_signature: "Alex Example", agreement_signed_at: "2026-07-01T00:04:00Z" });
  assert.deepEqual(await signatureText(custom),
    ["ELECTRONIC SIGNATURE", "Alex Example", "Signed on June 30, 2026 at 8:04:00 PM EDT"]);
  const external = await serviceAgreementPdf(estimate, { paymentProvider: "external", agreementSource: "instant_quote" });
  assert.deepEqual(await signatureText(external), await signatureText(instant));
  assert.ok((await serviceAgreementPdf(estimate, { paymentProvider: "external", agreementSource: "administrator_evidence" })).equals(original));
  assert.ok((await emailedAgreement({ agreement_signature: "Missing Timestamp" })).equals(original));
  assert.ok((await emailedAgreement({ agreement_signed_at: "2026-07-01T00:04:00Z" })).equals(original));
  assert.ok((await emailedAgreement({ agreement_signed_at: "invalid", agreement_signature: "Invalid Time" })).equals(original));
  const multilingual = await serviceAgreementPdf({ agreementAcceptance: { ...agreementAcceptance, signedName: "王小明" } }, {});
  assert.equal((await signatureText(multilingual))[0], "ELECTRONIC SIGNATURE");
  assert.ok(fs.readFileSync(`assets/agreements/${AGREEMENT_VERSION}.pdf`).equals(original));
  console.log("Customer-specific agreement signatures, New York time, missing evidence and unsigned template passed. Email mocked.");
})().catch(error => { console.error(error); process.exitCode = 1; });
