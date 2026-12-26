const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const twilio = require("twilio");
const phone = "+12125550100", business = "+17185550120", other = "+12125550123";
const booking = {id:"visit_1",phone,client_name:"Test Customer",schedule:"2030-04-12T14:00:00Z"};
Object.assign(process.env,{
  TWILIO_ACCOUNT_SID:"AC" + "1".repeat(32), TWILIO_AUTH_TOKEN:"fake",
  TWILIO_API_KEY_SID:"SK" + "2".repeat(32), TWILIO_API_KEY_SECRET:"test-only",
  TWILIO_TWIML_APP_SID:"AP" + "3".repeat(32), TWILIO_FROM_NUMBER:business,
  SUPABASE_URL:"https://storage.test", SUPABASE_SERVICE_ROLE_KEY:"local-test", PUBLIC_SITE_URL:"https://desk.test"
});
const db = require("../api/booking/_additional-store");
const shared = require("../api/booking/_shared");
shared.getBooking = async () => booking;
const {handle} = require("../api/crm/_staff-contact");
const {handleVoiceCall} = require("../api/crm/_voice");
const desk = require("../api/crm/_staff-desk");
const session = {visitor_contact:phone,page_url:"sms:" + business,id:"conversation"};
const context = {booking,taskId:booking.id,visit:"1",canManage:true,employeeId:"IMAN-000001",web:true,session:"mock"};
const sms = [
  {sender:"visitor",session,client_message_id:"sms-in:SM1",twilio_message_sid:"SM1",body:"Hello"},
  {sender:"owner",session,client_message_id:"crm-out:SM2",body:"See https://desk.test/approve?secret"},
  {sender:"system",session,client_message_id:"sms-out:SM1",body:"Good morning"},
  {sender:"visitor",session,client_message_id:"sms-in:SM3",body:"website chat"},
  {sender:"visitor",session:{...session,visitor_contact:other},client_message_id:"sms-in:SM4",twilio_message_sid:"SM4",body:"another customer"},
  {sender:"owner",session,client_message_id:"crm-out:SM5",body:"Verification code 123456"}
];
const calls = [
  {call_direction:"inbound",caller_phone:phone,recipient_phone:business,transcript_text:"private",call_duration_seconds:59},
  {call_direction:"outbound",caller_phone:business,recipient_phone:phone,summary:"private"},
  {call_direction:"outbound",caller_phone:phone,recipient_phone:other,summary:"wrong customer"}
];
const queued = [];
const reply = rows => new Response(JSON.stringify(rows),{status:200});
global.fetch = async (url,options) => {
  const {hostname,pathname,searchParams:q} = new URL(url);
  if (hostname === "api.twilio.com") {
    queued.push(Object.fromEntries(new URLSearchParams(options.body)));
    return reply({sid:"SM123"});
  }
  assert.equal(hostname,"storage.test");
  const data = options.body && JSON.parse(options.body);
  if (pathname.endsWith("/live_chat_sessions")) {
    if (q.has("short_code")) return reply([]);
    if (options.method === "POST") {
      assert.match(data.id,/^STAFF-SMS-/);
      return reply([data]);
    }
    return reply([session]);
  }
  if (pathname.endsWith("/live_chat_messages")) {
    if (data) { sms.unshift({...data,session}); return reply([data]); }
    assert.equal(q.get("session.visitor_contact"),"eq." + phone);
    return reply(sms);
  }
  if (pathname.endsWith("/receptionist_call_logs")) {
    if (options.method === "POST") { calls.push(data); return reply([data]); }
    if (q.has("or")) { assert.ok(q.get("or").includes(phone)); return reply(calls); }
    const row = calls.find(row => q.has("conversation_id") ?
      q.get("conversation_id") === "eq." + row.conversation_id && row.call_status === "connecting" :
      row.metadata?.parent_sid && q.get("metadata->>parent_sid") === "eq." + row.metadata.parent_sid &&
      q.get("recipient_phone") === "eq." + row.recipient_phone);
    if (row && data) Object.assign(row,data);
    return reply(row ? [row] : []);
  }
  throw Error("Unexpected request " + pathname);
};
db.rpc = async name => { assert.equal(name,"consume_staff_desk_limit"); return true; };
desk.dialBooking = async meta => {
  assert.equal(meta.source_id,booking.id);
  assert.equal(meta.employee_id,context.employeeId);
  return booking;
};
const response = () => ({setHeader(){},end(body){this.body = body;}});
async function operation(body,verify=async()=>{}) {
  const req = Object.assign(Readable.from([JSON.stringify(body)]), {method:"POST"});
  const res = response();
  await handle(req,res,context,verify);
  return JSON.parse(res.body);
}

const sid = "CA" + "a".repeat(32);
async function webhook(from,extra={}) {
  const body = {AccountSid:process.env.TWILIO_ACCOUNT_SID,From:from,Caller:from,CallSid:sid,To:other,...extra};
  const signature = twilio.getExpectedTwilioSignature("fake","https://desk.test/api/crm/voice-call",body);
  const res = response();
  await handleVoiceCall({method:"POST",headers:{"x-twilio-signature":signature},body},res);
  return res;
}

async function run() {
  const history = await operation({action:"history"});
  assert.deepEqual(history.items.map(row => row.text), ["Hello","See [link hidden]","Good morning","Private message hidden"]);
  const {contact} = history;
  const log = await operation({action:"history",channel:"calls"});
  assert.deepEqual(log.items.map(row=>row.direction),["inbound","outbound"]);
  assert.doesNotMatch(JSON.stringify(log),/private|transcript|summary|wrong customer/);
  await assert.rejects(operation({action:"text",contact,message:"Hello",phone:other}),{statusCode:400});
  await assert.rejects(operation({action:"text",contact:"stale",message:"Hello"}),{statusCode:409});
  await assert.rejects(operation({action:"text",contact,message:"  "}),{statusCode:400});
  let checks = 0;
  await assert.rejects(operation({action:"text",contact,message:"Hello"},async()=>{
    if (++checks === 2) throw db.fail("Unassigned",403);
  }),{statusCode:403});
  assert.equal(queued.length,0);
  await operation({action:"text",contact,message:"Hello"});
  assert.deepEqual(queued,[{From:business,To:phone,Body:"Hello"}]);
  assert.equal(sms[0].client_message_id,"crm-out:SM123");
  assert.match(sms[0].session_id,/^STAFF-SMS-/);
  assert.equal(await require("../api/chat/_shared").getSession(sms[0].session_id),null);
  await assert.rejects(operation({action:"call",contact,To:other}),{statusCode:400});
  async function identity() {
    const {token} = await operation({action:"call",contact});
    const payload = JSON.parse(Buffer.from(token.split(".")[1],"base64url"));
    assert.match(payload.grants.identity,/^iman_shift_[a-f0-9]{32}$/);
    assert.ok(payload.exp - payload.iat <= 120);
    return "client:" + payload.grants.identity;
  }
  const from = await identity();
  assert.equal((await webhook("client:unknown")).statusCode,403);
  assert.equal((await webhook("client:iman-crm-owner",{Caller:from})).statusCode,403);
  const connected = await webhook(from);
  assert.equal(connected.statusCode,200);
  assert.ok(connected.body.includes(phone) && connected.body.includes(business) && !connected.body.includes(other));
  assert.match(connected.body,/statusCallbackEvent="answered completed"/);
  assert.equal((await webhook(from)).statusCode,403);
  await webhook(business,{ParentCallSid:sid,To:phone,CallStatus:"completed",CallDuration:"95"});
  assert.equal(calls.at(-1).call_duration_seconds,95);
  const expired = await identity();
  calls.at(-1).call_started_at = "2000-01-01T12:00:00Z";
  assert.equal((await webhook(expired)).statusCode,403);
  const changed = await identity();
  booking.phone = other;
  assert.equal((await webhook(changed)).statusCode,403);
  booking.phone = phone;
  db.rpc = async () => false;
  await assert.rejects(operation({action:"call",contact}),{statusCode:429});
  console.log("Staff Desk communication tests passed.");
}
run().catch(error=>{ console.error(error); process.exitCode=1; });
