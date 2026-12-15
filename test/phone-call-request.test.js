const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Readable } = require("node:stream");
const { sign } = require("retell-sdk/lib/webhook_auth");
const form = require("../api/form-notification");
const { buildManualCallRow, buildRetellCallRow, upsertCallLog } = require("../api/receptionist/_shared");
const { isCallbackRecord, toClientCallback } = require("../api/crm/_callbacks");

Object.assign(process.env, {
  RETELL_API_KEY: "test-only", SUPABASE_URL: "https://db.example.test", SUPABASE_SERVICE_ROLE_KEY: "test",
  TWILIO_ACCOUNT_SID: "test", TWILIO_AUTH_TOKEN: "test", TWILIO_FROM_NUMBER: "+12125550100",
  FORM_NOTIFICATION_TO: "+12125550101"
});
const calls = new Map(), texts = [];
let dbOffline = false;
global.fetch = async (url, options) => {
  const respond = data => ({ ok: true, text: async () => JSON.stringify(data) });
  if (url.startsWith("https://api.twilio.com/")) {
    texts.push(Object.fromEntries(new URLSearchParams(options.body)));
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
  const [fallback, react] = html.match(/<input name="email"[^>]*>/g);
  assert.doesNotMatch(fallback, /required/);
  assert.match(react, /required=\{Boolean\(residentialQuoteRequest\)\}/);
  assert.match(html, /form.elements.email.required = true/);
  await submit(payload, 401, "retell-callback", false);
  await submit({ ...payload, args: { ...args, callback_confirmed: false } }, 400);
  await submit({ ...payload, args: { ...args, callback_confirmed: undefined } }, 400);
  await submit({ ...payload, call: { ...call, call_type: "web_call" } }, 400);
  for (const invalid of [{ phone: call.to_number }, { phone: "blocked" }, { zip: "0123" }, { last_name: "" }]) {
    await submit({ ...payload, args: { ...args, ...invalid } }, 422);
  }
  dbOffline = true;
  await submit(payload, 503);
  dbOffline = false;
  assert.equal(texts.length + calls.size, 0);
  const event = { event: "transfer_cancelled", call: { ...call,
    transcript: "Our representatives are busy. Would you like a callback? No thanks." } };
  const transferAlert = buildManualCallRow({
    callId: call.call_id, callbackRequested: true, summary: "Representatives are busy"
  }, { source: "retell_notify_agent", transferRequested: true });
  assert.equal(isCallbackRecord(transferAlert), false);
  assert.equal(isCallbackRecord(await upsertCallLog(buildRetellCallRow(event))), false);
  assert.deepEqual(await submit(payload, 200), { ok: true, submitted: true });
  assert.equal(texts.length, 1);
  assert.equal(texts[0].To, process.env.FORM_NOTIFICATION_TO);
  for (const detail of ["Phone call request", "Jane Test", "+12125550103", "11421", args.message]) {
    assert.ok(texts[0].Body.includes(detail));
  }
  const saved = calls.get(call.call_id);
  assert.equal(isCallbackRecord(saved), true);
  assert.equal(toClientCallback(saved).status, "Pending");
  assert.equal(toClientCallback(saved).phone, "+12125550103");
  assert.equal(saved.caller_phone, call.from_number);
  saved.metadata.iman_callback.status = "Called";
  await upsertCallLog(transferAlert);
  await upsertCallLog(buildRetellCallRow({ event: "call_analyzed", call: { ...call, transcript: "Goodbye." } }));
  await submit(payload, 200);
  assert.equal(texts.length, 1);
  const final = calls.get(call.call_id);
  assert.equal(final.transcript_text, "Goodbye.");
  assert.equal(final.transfer_requested, true);
  assert.equal(toClientCallback(final).status, "Called");
  assert.equal(toClientCallback(final).customerName, "Jane Test");
  const fresh = { ...payload, call: { ...call, call_id: "call_456", from_number: "anonymous" } };
  await Promise.all([submit(fresh, 200), submit(fresh, 200)]);
  assert.equal(texts.length, 2);
  await submit({ source: "Phone call request", event: "submitted", fields: {
    "First Name": "Jane", "Last Name": "Test", "Phone Number": args.phone, "ZIP Code": args.zip
  } }, 200, "", false);
  assert.equal(texts.length, 3);
  assert.doesNotMatch(texts[2].Body, /Email:/);
  console.log("Phone call requests passed with simulated Retell, storage and owner SMS.");
})().catch(error => { console.error(error); process.exitCode = 1; });
