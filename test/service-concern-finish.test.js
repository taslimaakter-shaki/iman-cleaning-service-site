const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const shared = require("../api/service-concern/_shared");
const originalGoogleClients = shared.getGoogleClients;
const originalFetch = global.fetch;
const testEnv = {
  SERVICE_CONCERN_SECRET: "test-only-service-concern-secret",
  QUOTE_EMAIL_TO: "office@example.com",
  FORM_NOTIFICATION_TO: "+12025550101",
  TWILIO_FROM_NUMBER: "+12025550102",
  TWILIO_ACCOUNT_SID: "test-account",
  TWILIO_AUTH_TOKEN: "test-only"
};
const originalEnv = Object.fromEntries(Object.keys(testEnv).map(key => [key, process.env[key]]));
const records = [];
const emails = [];
const texts = [];
const ownerTexts = () => texts.filter(message => message.To === testEnv.FORM_NOTIFICATION_TO);
let failedRecipient = "";
const evidenceFiles = {};

shared.getGoogleClients = () => ({
  config: { parentFolderId: "test-parent" },
  drive: { files: { async get({ fileId }) {
    return { data: evidenceFiles[fileId] || {} };
  }, async create(params) {
    records.push(JSON.parse(params.media.body));
    return { data: { id: "test-record" } };
  } } },
  gmail: { users: { messages: { async send({ requestBody }) {
    const message = Buffer.from(requestBody.raw, "base64url").toString("utf8");
    emails.push(message);
    if (failedRecipient && message.includes(`\r\nTo: ${failedRecipient}\r\n`)) throw new Error("Simulated mail failure");
    return { data: { id: "test-email" } };
  } } } }
});
// Exercise the actual owner alert policy and both SMS paths without contacting Twilio.
global.fetch = async (url, options) => {
  assert.equal(url, "https://api.twilio.com/2010-04-01/Accounts/test-account/Messages.json");
  const message = Object.fromEntries(new URLSearchParams(options.body));
  texts.push(message);
  if (message.To === failedRecipient) throw new Error("Simulated text failure");
  return { ok: true, text: async () => JSON.stringify({ sid: "test-sms" }) };
};
const handler = require("../api/service-concern/_finish");
shared.getGoogleClients = originalGoogleClients;

const baseFields = {
  "Full name": "Test Customer", "Email address": "test@example.com", "Phone number": "2025550100",
  "Preferred contact method": "Email", "Service address": "123 Test Street",
  "Date of cleaning service": "2026-09-08", "Type of service": "Standard Cleaning",
  "Approximate time team left": "12:00", "Type of concern": "Area was not cleaned",
  "Areas affected": "Kitchen", "Detailed explanation": "Please review the kitchen counter.",
  "Requested resolution": "Please arrange a return visit.",
  "Reported before team left": "No, I noticed it after the team left",
  "When concern first noticed": "Today at noon",
  "Evidence unavailable explanation": "I no longer have access to the property."
};
const legacyFields = Object.fromEntries([
  "Accuracy confirmation", "Resolution disclaimer", "Contact authorization", "Booking-change acknowledgement"
].map(key => [key, "Confirmed"]));

const pdf = { id: "receipt", mimeType: "application/pdf", size: 100 };
evidenceFiles[pdf.id] = {
  ...pdf, name: "receipt.pdf", parents: ["test-evidence"],
  appProperties: { iman_record_type: "service_concern_evidence", case_number: "ICS-SC-TEST-1000" }
};

async function request(confirmations, extraFields = {}, uploads = [pdf]) {
  const caseNumber = "ICS-SC-TEST-1000";
  const uploadToken = shared.signCase({ caseNumber, folderId: "test-evidence", expiresAt: Date.now() + 60000 });
  const req = Readable.from([JSON.stringify({ uploadToken, caseNumber, fields: { ...baseFields, ...confirmations, ...extraFields }, uploads })]);
  req.method = "POST";
  req.headers = {};
  const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
  await handler(req, res);
  return res;
}

(async () => {
  Object.assign(process.env, testEnv);
  assert.equal((await request({})).statusCode, 400);
  for (const value of [false, true, "", "false", "on", ["Confirmed"]]) {
    assert.equal((await request({ "Customer confirmation": value })).statusCode, 400);
  }
  for (const missing of Object.keys(legacyFields)) {
    const partial = { ...legacyFields };
    delete partial[missing];
    assert.equal((await request(partial)).statusCode, 400);
  }
  assert.equal((await request({ ...legacyFields, "Customer confirmation": "" })).statusCode, 400);
  assert.equal(records.length, 0, "Missing confirmation must not create a case");
  assert.equal(emails.length + texts.length, 0, "Missing confirmation must not send notifications");

  const missingEvidence = await request(legacyFields, {}, []);
  assert.equal(missingEvidence.statusCode, 400);
  assert.match(missingEvidence.body.error, /at least one/, "An explanation cannot replace all evidence");
  const combined = await request({ "Customer confirmation": "Confirmed" });
  assert.equal(combined.statusCode, 200);
  assert.equal(records[0].fields["Customer confirmation"], "Confirmed");
  assert.equal(records[0].confirmationMethod, "single_checkbox");
  assert.match(records[0].fields["Evidence review status"], /Evidence exception/);
  for (const key of Object.keys(legacyFields)) assert.equal(records[0].fields[key], undefined);
  assert.equal(emails.length, 2);
  const customerEmail = emails.find(message => message.includes(`\r\nTo: ${baseFields["Email address"]}\r\n`));
  assert.ok(customerEmail, "Send the confirmation to the customer");
  const parts = customerEmail.split(/Content-Type: text\/(?:plain|html); charset="UTF-8"\r\n\r\n/).slice(1);
  assert.equal(parts.length, 2);
  for (const body of parts) {
    assert.ok(body.includes(records[0].caseNumber));
    assert.match(body, /contact you within 24–48 hours using your preferred contact method/);
    assert.match(body, /IMAN Cleaning Service LLC/);
    assert.match(body, /929-232-1930/);
    assert.ok(body.includes("www.imancleaningservice.com"));
  }
  assert.ok(parts[1].includes('href="tel:+19292321930"'));
  assert.ok(parts[1].includes('href="https://www.imancleaningservice.com"'));
  const officeEmail = emails.find(message => message.includes(`\r\nTo: ${testEnv.QUOTE_EMAIL_TO}\r\n`));
  assert.ok(officeEmail.includes(`Reply-To: ${baseFields["Email address"]}`));
  assert.ok(officeEmail.includes(records[0].caseNumber));
  assert.ok(officeEmail.includes(records[0].folderLink));
  assert.ok(officeEmail.includes(baseFields["Detailed explanation"]));
  assert.ok(officeEmail.includes(baseFields["Requested resolution"]));
  assert.equal(texts.length, 2);
  assert.equal(combined.body.ownerSmsStatus, "sent");
  assert.equal(combined.body.customerSmsStatus, "sent");
  assert.equal(ownerTexts().length, 1);
  assert.ok(texts.some(message => message.To === "+12025550100" && message.Body.includes(records[0].caseNumber)));
  const ownerAlert = ownerTexts()[0].Body;
  assert.ok(ownerAlert.includes("Service concern submitted"));
  assert.ok(ownerAlert.includes(records[0].caseNumber));
  assert.ok(ownerAlert.includes("Complaints & Concerns"));
  assert.doesNotMatch(ownerAlert, /drive\.google|Test Customer|test@example|123 Test Street|kitchen counter/i);

  assert.equal((await request(legacyFields)).statusCode, 200, "Already-open legacy forms must still submit");
  assert.equal(records[1].confirmationMethod, "separate_checkboxes");
  for (const key of Object.keys(legacyFields)) assert.equal(records[1].fields[key], "Confirmed");
  const confirmation = { "Customer confirmation": "Confirmed" };
  const photoFields = { "Evidence unavailable explanation": "", "Evidence timing": "Immediately after the cleaning", "Photos taken before cleaning": "No" };
  function registerPhoto(id) {
    evidenceFiles[id] = { id, name: `${id}.jpg`, mimeType: "image/jpeg", size: 100, parents: ["test-evidence"], appProperties: { iman_record_type: "service_concern_evidence", case_number: "ICS-SC-TEST-1000" } };
    return { id, mimeType: "image/jpeg", size: 100 };
  }
  const photos = ["photo-a", "photo-b"].map(registerPhoto);
  assert.equal((await request(confirmation, photoFields, [])).statusCode, 400);
  assert.equal((await request(confirmation, photoFields, [photos[0]])).statusCode, 400);
  assert.equal((await request(confirmation, photoFields, [photos[0], photos[0]])).statusCode, 400);
  evidenceFiles["photo-b"].parents = ["another-case"];
  assert.equal((await request(confirmation, photoFields, photos)).statusCode, 400);
  evidenceFiles["photo-b"].parents = ["test-evidence"];
  evidenceFiles["photo-b"].mimeType = "application/pdf";
  assert.equal((await request(confirmation, photoFields, photos)).statusCode, 400, "Client cannot claim a PDF is a photo");
  assert.equal(records.length, 2, "Invalid evidence must not create a case or send notifications");
  assert.equal(emails.length, 4);
  assert.equal(texts.length, 4);
  evidenceFiles["photo-b"].mimeType = "image/jpeg";
  assert.equal((await request(confirmation, photoFields, photos)).statusCode, 200);
  assert.equal(records[2].uploads.length, 2);
  assert.equal(records[2].uploads[1].webViewLink, "https://drive.google.com/file/d/photo-b/view");
  assert.equal(records[2].fields["Evidence review status"], "Supporting evidence provided");
  assert.match(ownerTexts()[2].Body, /Evidence files: 2\n/);

  // JSON serialization omits these keys, just like the shorter customer form.
  const simplified = {
    "Type of service": undefined, "Approximate time team left": undefined,
    "Type of concern": undefined, "Areas affected": undefined,
    "When concern first noticed": undefined, "Reported before team left": undefined,
    "Evidence unavailable explanation": undefined
  };
  assert.equal((await request(confirmation, { ...simplified, "Detailed explanation": "" })).statusCode, 400);
  for (const answer of [undefined, null, "", "  \n\t ", ["Yes"], true]) {
    const rejected = await request(confirmation, { ...simplified, "Requested resolution": answer });
    assert.equal(rejected.statusCode, 400);
    assert.match(rejected.body.error, /Preferred resolution is required/);
  }
  const empty = await request(confirmation, simplified, []);
  assert.equal(empty.statusCode, 400);
  assert.match(empty.body.error, /at least one photo, video, or PDF/);
  assert.equal(records.length, 3, "No record should be saved without evidence");
  assert.equal(emails.length, 6);
  assert.equal(texts.length, 6);
  assert.equal((await request(confirmation, simplified)).statusCode, 200);
  assert.equal(records[3].fields["Requested resolution"], baseFields["Requested resolution"]);
  assert.equal(records[3].fields["Detailed explanation"], baseFields["Detailed explanation"]);
  for (const key of Object.keys(simplified)) assert.ok(!Object.hasOwn(records[3].fields, key));
  assert.equal(records[3].uploads[0].mimeType, "application/pdf");
  assert.match(ownerTexts()[3].Body, /Evidence files: 1\n/);
  assert.equal((await request(confirmation, simplified, [photos[0]])).statusCode, 400);
  const requestText = "Please call me to discuss the missed spots.\nI'd like to arrange a return visit.";
  assert.equal((await request(confirmation, { ...photoFields, ...simplified, "Requested resolution": requestText }, [photos[0]])).statusCode, 200);
  assert.equal(records[4].fields["Requested resolution"], requestText);
  assert.equal(records[4].uploads.length, 1);
  assert.match(ownerTexts()[4].Body, /Evidence files: 1\n/);
  const batch = Array.from({ length: 101 }, (_, index) => registerPhoto(`photo-${index + 1}`));
  const simplifiedPhotos = { ...photoFields, ...simplified };
  const tooMany = await request(confirmation, simplifiedPhotos, batch);
  assert.equal(tooMany.statusCode, 400);
  assert.match(tooMany.body.error, /no more than 100 files/);
  assert.equal(records.length, 5);
  assert.equal(emails.length, 10);
  assert.equal(texts.length, 10);
  const fullBatch = batch.slice(0, 100);
  assert.equal((await request(confirmation, simplifiedPhotos, fullBatch)).statusCode, 200);
  assert.deepEqual(records[5].uploads.map(file => file.id), fullBatch.map(file => file.id));
  assert.match(ownerTexts()[5].Body, /Evidence files: 100\n/);
  failedRecipient = testEnv.QUOTE_EMAIL_TO;
  const mailFailure = await request(confirmation, simplified);
  assert.equal(mailFailure.statusCode, 200);
  assert.deepEqual(mailFailure.body.emailStatus, ["rejected", "fulfilled"]);
  assert.equal(mailFailure.body.ownerSmsStatus, "sent");
  failedRecipient = testEnv.FORM_NOTIFICATION_TO;
  const smsFailure = await request(confirmation, simplified);
  assert.equal(smsFailure.statusCode, 200);
  assert.equal(smsFailure.body.ownerSmsStatus, "error");
  assert.equal(smsFailure.body.customerSmsStatus, "sent");
  assert.deepEqual(smsFailure.body.emailStatus, ["fulfilled", "fulfilled"]);
  assert.equal(records.length, 8);
  console.log("Service concern finish tests passed: required combined confirmation, legacy compatibility, saved records and mocked notifications.");
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => {
  global.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
