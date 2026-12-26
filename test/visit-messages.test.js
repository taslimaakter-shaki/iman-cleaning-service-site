const assert = require("node:assert/strict");
const {buildMessages,notify,sendAcknowledgment} = require("../api/crm/_visit-messages");
const texts = require("../api/booking/_notifications");
const google = require("../api/quote/_shared");
const booking = {client_name:"Avery R",email:"avery@example.test",phone:"+12125550128"};
const token = "test_visit_decision", url = "https://www.imancleaningservice.com/visit-quote.html#" + token;
const offer = buildMessages(url,booking.client_name);
assert.equal(offer.sms,"Hi Avery, our team has completed the initial walkthrough and prepared a few recommendations for your cleaning. " +
  "Please review your options and confirm whether you'd like to proceed with the recommended cleaning plan or your original booking. " +
  "Your original plan stays in effect until you approve a change.\n\n" +
  url + "\n\nThank you for choosing IMAN Cleaning Service!");
assert.equal(offer.subject,"Your Cleaning Plan – Ready for Review");
assert.match(offer.text,/^Hi Avery,\n\nFollowing our initial walkthrough/);
assert.ok(offer.text.includes("Please take a moment to review your options and confirm your preferred cleaning plan. You are welcome to approve the recommended plan or continue with your original booking."));
assert.ok(offer.text.endsWith("Warm regards,\nIMAN Cleaning Service LLC\n\nReview My Cleaning Plan\n" + url));
for (const message of [offer.sms,offer.text,offer.html]) {
  assert.match(message,/Your original plan stays in effect until you approve a change\./);
  assert.doesNotMatch(message,/before we begin|before our team begins|once we receive your confirmation/i);
  assert.doesNotMatch(message,/Avery R|\$|minutes|hours|bedroom|pet fee|payment|card|hold|grease/i);
}
assert.match(buildMessages(url,"  Ana-María Rose  ").sms,/^Hi Ana-María,/);
assert.match(buildMessages(url).text,/^Hi there,/);
assert.doesNotMatch(buildMessages(url,"<img> Example").html,/<img>/);
assert.ok(offer.html.includes('href="' + url + '"'));
assert.equal(offer.html.split(url).length,2);
assert.equal(offer.html.replace(/<[^>]+>/g," ").trim().replace(/\s+/g," "),
  "IMAN Cleaning Service LLC " + offer.text.replace(url,"").trim().replace(/\s+/g," "));
assert.ok(buildMessages("https://example.test/?a=1&b=2").html.includes('href="https://example.test/?a=1&amp;b=2"'));

(async () => {
  const send = texts.sendCustomerSms, get = google.getGoogleClients;
  try {
    // Both providers must start without waiting for either provider to finish.
    let release, raw, sms, to;
    const pending = new Promise(resolve => {release = resolve;});
    texts.sendCustomerSms = async (phone,body) => {sms = body; to = phone; await pending; return {status:"sent"};};
    const mock = send => () => ({config:{emailFrom:"office@example.test"}, gmail:{users:{messages:{send}}}});
    google.getGoogleClients = mock(async args => {raw = Buffer.from(args.requestBody.raw,"base64url").toString();});
    const delivery = notify(booking,token);
    assert.equal(to,booking.phone);
    assert.equal(sms,offer.sms);
    const subject = raw.match(/To: avery@example.test\r\nSubject: =\?UTF-8\?B\?([^?]+)\?=/);
    assert.equal(Buffer.from(subject[1],"base64").toString(),offer.subject);
    const parts = [...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+\/=\r\n]+)/g)]
      .map(m => Buffer.from(m[1],"base64").toString().replace(/\r\n/g,"\n"));
    assert.deepEqual(parts,[offer.text,offer.html]);
    release();
    assert.equal(await delivery,"both");
    texts.sendCustomerSms = async () => {throw Error("Text unavailable");};
    assert.equal(await notify(booking,token),"email");
    google.getGoogleClients = mock(async () => {throw Error("Email unavailable");});
    assert.equal(await notify(booking,token),"failed");
    texts.sendCustomerSms = async () => ({status:"sent"});
    assert.equal(await notify(booking,token),"sms");
    google.getGoogleClients = mock(async () => {throw Error("Unexpected email");});
    assert.equal(await notify({...booking,email:""},token),"sms");
    let acknowledgmentCount = 0;
    const confirmations = [];
    texts.sendCustomerSms = async (phone,body) => {
      confirmations.push({phone,body});
      return {status:"sent"};
    };
    google.getGoogleClients = mock(async args => {
      acknowledgmentCount++;
      raw = Buffer.from(args.requestBody.raw,"base64url").toString();
    });
    assert.deepEqual(await sendAcknowledgment(booking,"sample-version"),{email:"sent",sms:"sent"});
    assert.deepEqual(confirmations,[{phone:booking.phone,body:"Hi Avery, thank you for approving the recommended cleaning plan. We'll email your final invoice after your cleaning is complete.\n\nIMAN Cleaning Service"}]);
    assert.match(raw,/Message-ID: <visit-sample-version@imancleaningservice.com>/);
    assert.doesNotMatch(raw,/attachment|application\/pdf|filename=|multipart\/mixed/i);
    const bodies = [...raw.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+\/=\r\n]+)/g)]
      .map(m => Buffer.from(m[1],"base64").toString());
    assert.equal(bodies.length,2);
    for (const content of bodies) {
      assert.match(content,/Hi Avery,/);
      assert.match(content,/final invoice after your cleaning is complete/);
      assert.doesNotMatch(content,/attached|href=|\$|\.pdf|card|hold/i);
    }
    assert.deepEqual(await sendAcknowledgment({...booking,email:""},"sample-version"),{email:"skipped",sms:"sent"});
    assert.equal(acknowledgmentCount,1);
    assert.deepEqual(await sendAcknowledgment({...booking,phone:""},"sample-version"),{email:"sent",sms:"skipped"});
    assert.equal(confirmations.length,2);
    google.getGoogleClients = mock(async () => {throw Error("Delivery not confirmed");});
    assert.deepEqual(await sendAcknowledgment(booking,"sample-version"),{email:"uncertain",sms:"sent"});
    google.getGoogleClients = mock(async () => {});
    texts.sendCustomerSms = async () => {throw Error("Delivery not confirmed");};
    assert.deepEqual(await sendAcknowledgment(booking,"sample-version"),{email:"sent",sms:"uncertain"});
    texts.sendCustomerSms = async () => ({status:"failed"});
    assert.deepEqual(await sendAcknowledgment(booking,"sample-version"),{email:"sent",sms:"failed"});
    console.log("Walkthrough messages passed. Both channels share one decision. All sends mocked.");
  } finally {
    texts.sendCustomerSms = send;
    google.getGoogleClients = get;
  }
})().catch(error => {console.error(error);process.exitCode=1;});
