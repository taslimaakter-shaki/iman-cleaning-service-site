const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { transformSync } = require("esbuild");
const { Readable } = require("node:stream");
const { sign } = require("retell-sdk/lib/webhook_auth");
const form = require("../api/form-notification");
const { buildManualCallRow, buildRetellCallRow, upsertCallLog } = require("../api/receptionist/_shared");
const { isCallbackRecord, toClientCallback } = require("../api/crm/_callbacks");

Object.assign(process.env, {
  RETELL_API_KEY: "test-only", SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test",
  TWILIO_ACCOUNT_SID: "test", TWILIO_AUTH_TOKEN: "test", TWILIO_FROM_NUMBER: "+12125550100",
  FORM_NOTIFICATION_TO: "+12125550101", QUOTE_EMAIL_TO: "owner@example.test"
});
const calls = new Map(), texts = [], emails = [];
let dbOffline = false, smsOffline = false, emailOffline = false;
require("../api/quote/_shared").getGoogleClients = () => ({
  gmail: { users: { messages: { send: async ({ requestBody }) => {
    emails.push(Buffer.from(requestBody.raw, "base64url").toString());
    if (emailOffline) throw Error("email unavailable");
    return { data: { id: "mock-email" } };
  } } } }
});
global.fetch = async (url, options) => {
  const respond = data => ({ ok: true, text: async () => JSON.stringify(data) });
  if (url.startsWith("https://api.twilio.com/")) {
    texts.push(Object.fromEntries(new URLSearchParams(options.body)));
    if (smsOffline) throw Error("SMS unavailable");
    return respond({ sid: "mock" });
  }
  assert.ok(url.startsWith("https://db.example.test/rest/v1/receptionist_call_logs?"));
  if (dbOffline) throw Error("offline");
  const body = options.body && JSON.parse(options.body);
  const params = new URL(url).searchParams;
  const id = params.get("conversation_id")?.slice(3) || body.conversation_id;
  const prior = calls.get(id);
  if (options.method === "POST" && prior && options.headers.Prefer.includes("ignore-duplicates")) return respond([]);
  if (options.method === "PATCH" && (!prior || (params.size > 1 && prior.metadata.iman_callback))) return respond([]);
  if (body) calls.set(id, { ...prior, ...body });
  return respond(calls.has(id) ? [calls.get(id)] : []);
};

const call = { call_id: "call_123", call_type: "phone_call", direction: "inbound",
  from_number: "+12125550102", to_number: "+12125550100" };
const args = { first_name: "Jane", last_name: "Test", phone: "212-555-0103",
  zip: "11421", message: "Please call after 3 PM", callback_confirmed: true };
const payload = { call, name: "request_phone_call", args };
async function submit(data, status, action = "retell-callback", signed = true) {
  const raw = JSON.stringify(data);
  const request = Readable.from([Buffer.from(raw)]);
  request.query = { action };
  request.method = "POST";
  request.headers = signed ? { "x-retell-signature": await sign(raw, "test-only") } : {};
  const response = { setHeader() {}, end(raw) { this.body = JSON.parse(raw); } };
  await form(request, response);
  assert.equal(response.statusCode, status, JSON.stringify(response.body));
  if (action) assert.equal(response.body.ok, status === 200);
  return response.body;
}

(async () => {
  const html = fs.readFileSync("contact.html", "utf8");
  const staticForm = html.match(/<form [^>]*data-static-contact-form[^>]*>[\s\S]*?<\/form>/)[0];
  assert.match(staticForm, /Full name<\/span><input name="fullName".*autocomplete="name".*required/);
  assert.doesNotMatch(staticForm, /name="(?:firstName|lastName)"/);
  const reactCode = html.match(/<script type="text\/babel">([\s\S]*?)<\/script>/)[1];
  transformSync(reactCode, { loader: "jsx" });
  assert.match(reactCode, /name="fullName".*autoComplete="name".*required/);
  assert.equal(html.match(/body: callbackRequestBody\(formData\)/g).length, 2);
  const buildBody = html.match(/function callbackRequestBody[\s\S]*?\n\}/)[0];
  function fromContact(data, residentialQuoteRequest = null) {
    const formData = new FormData();
    for (const [key, value] of Object.entries(data)) formData.set(key, value);
    return JSON.parse(vm.runInNewContext(buildBody + "\ncallbackRequestBody(formData)", { formData, residentialQuoteRequest }));
  }
  const [fallback, react] = html.match(/<input name="email"[^>]*>/g);
  assert.doesNotMatch(fallback, /required/);
  assert.match(react, /required=\{Boolean\(residentialQuoteRequest\)\}/);
  assert.match(html, /form.elements.email.required = true/);
  await submit(payload, 401, "retell-callback", false);
  await submit({ ...payload, args: { ...args, callback_confirmed: false } }, 400);
  await submit({ ...payload, args: { ...args, callback_confirmed: undefined } }, 400);
  await submit({ ...payload, call: { ...call, call_type: "web_call" } }, 400);
  for (const invalid of [{ phone: call.to_number }, { phone: "blocked" }, { zip: "0123" }, { first_name: "" },
    { full_name: "    " }, { full_name: "{{name}}" }]) {
    await submit({ ...payload, args: { ...args, ...invalid } }, 422);
  }
  dbOffline = true;
  await submit(payload, 503);
  dbOffline = false;
  assert.equal(texts.length + emails.length + calls.size, 0);
  const event = { event: "transfer_cancelled", call: { ...call,
    transcript: "Our representatives are busy. Would you like a callback? No thanks." } };
  const transferAlert = buildManualCallRow({
    callId: call.call_id, callbackRequested: true, summary: "Representatives are busy"
  }, { source: "retell_notify_agent", transferRequested: true });
  assert.equal(isCallbackRecord(transferAlert), false);
  assert.equal(isCallbackRecord(await upsertCallLog(buildRetellCallRow(event))), false);
  assert.deepEqual(await submit(payload, 200), { ok: true, submitted: true });
  assert.deepEqual([texts.length, emails.length], [1, 1]);
  assert.equal(texts[0].To, process.env.FORM_NOTIFICATION_TO);
  for (const detail of ["Phone call request", "Jane Test", "+12125550103", "11421", args.message]) {
    assert.ok(texts[0].Body.includes(detail));
    assert.ok(emails[0].includes(detail));
  }
  assert.match(emails[0], /crm\.html/);
  assert.doesNotMatch(emails[0], /12125550102/);
  const saved = calls.get(call.call_id);
  assert.equal(isCallbackRecord(saved), true);
  assert.equal(toClientCallback(saved).status, "Pending");
  assert.equal(toClientCallback(saved).phone, "+12125550103");
  assert.equal(saved.caller_phone, call.from_number);
  saved.metadata.iman_callback.status = "Called";
  await upsertCallLog(transferAlert);
  await upsertCallLog(buildRetellCallRow({ event: "call_analyzed", call: { ...call, transcript: "Goodbye." } }));
  await submit(payload, 200);
  assert.deepEqual([texts.length, emails.length], [1, 1]);
  const final = calls.get(call.call_id);
  assert.equal(final.transcript_text, "Goodbye.");
  assert.equal(final.transfer_requested, true);
  assert.equal(toClientCallback(final).status, "Called");
  assert.equal(toClientCallback(final).customerName, "Jane Test");
  const fresh = { ...payload, args: { ...args, last_name: "" },
    call: { ...call, call_id: "call_456", from_number: "anonymous" } };
  await Promise.all([submit(fresh, 200), submit(fresh, 200)]);
  assert.deepEqual([texts.length, emails.length], [2, 2]);
  assert.equal(toClientCallback(calls.get("call_456")).customerName, "Jane");
  for (const message of [texts[1].Body, emails[1]]) {
    assert.match(message, /Name: Jane\r?\n/);
    assert.match(message, /\+12125550103/);
    assert.match(message, /AI receptionist/);
    assert.match(message, /ZIP code: 11421/);
  }

  const web = { source: "Phone call request", event: "submitted", fields: {
    "First Name": "Jane", "Last Name": "Test", "Phone Number": args.phone, "ZIP Code": args.zip
  } };
  await submit({ ...web, event: "opened" }, 202, "", false);
  await submit({ ...web, fields: {} }, 422, "", false);
  await submit({ ...web, fields: { ...web.fields, "Last Name": "" } }, 422, "", false);
  assert.deepEqual([texts.length, emails.length], [2, 2]);
  assert.deepEqual(await submit(web, 200, "", false), { ok: true });
  assert.deepEqual([texts.length, emails.length], [3, 3]);
  for (const message of [texts[2].Body, emails[2]]) {
    assert.doesNotMatch(message, /Email:/);
    assert.match(message, /Jane Test/);
    assert.match(message, /ZIP code: 11421/);
    assert.match(message, /website/);
  }
  const withEmail = { ...web, fields: { ...web.fields, "Email Address": "client@example.test",
    "How can we help?": "Please call tomorrow", "Phone": "wrong" }, recipientOverride: ["+12125550111"] };
  await submit(withEmail, 200, "", false);
  for (const message of [texts[3].Body, emails[3]]) {
    assert.match(message, /client@example\.test/);
    assert.match(message, /Please call tomorrow/);
    assert.doesNotMatch(message, /wrong/);
  }
  const customQuote = "Customer requested a custom quote for a cleaning that exceeds one day.";
  const custom = fromContact({ firstName: "Jane", lastName: "Test", email: "client@example.test", phone: args.phone, zip: args.zip }, {});
  await submit(custom, 200, "", false);
  for (const message of [texts[4].Body, emails[4]]) assert.ok(message.includes(customQuote));

  const fullName = "Mary Ann O'Neill-Smith";
  const browser = fromContact({ fullName: " " + fullName + " ", phone: args.phone, zip: args.zip });
  assert.equal(browser.fields["Full Name"], fullName);
  assert.ok(!("First Name" in browser.fields) && !("Last Name" in browser.fields));
  await submit({ ...browser, fields: { ...browser.fields, "Full Name": "   " } }, 422, "", false);
  await submit(browser, 200, "", false);
  const reason = "Wants to add two rooms to an existing booking.";
  const voice = { ...payload, call: { ...call, call_id: "call_full" },
    args: { full_name: fullName, phone: args.phone, zip: args.zip, callback_confirmed: true, message: reason } };
  await submit(voice, 200);
  await submit(voice, 200);
  assert.equal(toClientCallback(calls.get("call_full")).customerName, fullName);
  assert.equal(toClientCallback(calls.get("call_full")).summary, reason);
  for (const message of [texts[6].Body, emails[6]]) assert.ok(message.includes("Reason for calling: " + reason));
  assert.deepEqual([texts.length, emails.length], [7, 7]);
  for (const i of [5, 6]) {
    for (const message of [texts[i].Body, emails[i]]) assert.ok(message.includes("Name: " + fullName));
  }

  emailOffline = true;
  assert.deepEqual(await submit(web, 200, "", false), { ok: true });
  emailOffline = false;
  smsOffline = true;
  assert.deepEqual(await submit(web, 200, "", false), { ok: true });
  emailOffline = true;
  assert.deepEqual(await submit(web, 503, "", false), { ok: false });
  // A voice request is already in the CRM even when both alerts are down.
  const noAlerts = { ...payload, args: { ...args, last_name: undefined }, call: { ...call, call_id: "call_789" } };
  await submit(noAlerts, 200);
  assert.equal(toClientCallback(calls.get("call_789")).status, "Pending");
  assert.deepEqual([texts.length, emails.length], [11, 11]);
  for (const sms of texts) assert.equal(sms.To, process.env.FORM_NOTIFICATION_TO);
  for (const email of emails) assert.match(email, /^To: owner@example\.test\r?$/m);
  console.log("Phone call requests passed with simulated Retell, storage, owner email and SMS.");
})().catch(error => { console.error(error); process.exitCode = 1; });
