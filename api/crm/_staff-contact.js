const { createHash, randomBytes } = require("node:crypto");
const db = require("../booking/_additional-store");
const { json, readJsonBody, getBooking } = require("../booking/_shared");
const { normalizeDialNumber, createStaffVoiceToken } = require("./_voice");
const communications = require("./_communications");
const { toClientCall } = require("./_calls");

const digest = value => createHash("sha256").update(value).digest("hex");
const pageSize = 30;
const callTable = "receptionist_call_logs";
const callSid = /^CA[0-9a-f]{32}$/i;
const changed = () => db.fail("Customer contact changed. Reopen the visit before continuing.", 409);

function destination(booking) {
  if (!/^\+?[\d\s().-]+$/.test(booking?.phone || "")) throw db.fail("No valid customer number for this visit.", 400);
  const phone = normalizeDialNumber(booking.phone);
  if (phone === normalizeDialNumber(process.env.TWILIO_FROM_NUMBER)) throw db.fail("Check the customer number with the office.", 400);
  return phone;
}

// Show the customer's SMS conversation, excluding chat, CRM notes, sign-in
// codes and private payment/approval links. Never return the underlying rows.
function messageText(body) {
  const text = String(body || "").slice(0,1600);
  if (/\b(?:verification code|sign[- ]?in code|one[- ]time (?:password|code)|security code|login code|passcode|password reset)\b/i.test(text)) {
    return "Private message hidden";
  }
  return text.replace(/(?:https?:\/\/|www\.|(?:\w+\.)?imancleaningservice\.com\/)\S+/gi, "[link hidden]");
}

async function texts(phone, offset) {
  const query = new URLSearchParams({
    select:"created_at,sender,body,client_message_id,twilio_message_sid,session:live_chat_sessions!inner(visitor_contact,page_url)",
    "session.visitor_contact":"eq." + phone,
    or:"(client_message_id.like.crm-out:*,client_message_id.like.sms-in:*,client_message_id.like.sms-out:*)",
    order:"created_at.desc,id.desc", limit:pageSize + 1, offset
  });
  const rows = await db.request("live_chat_messages?" + query);
  const business = "sms:" + normalizeDialNumber(process.env.TWILIO_FROM_NUMBER);
  const items = [];
  for (const row of rows.slice(0,pageSize)) {
    if (row.session?.visitor_contact !== phone) continue;
    const page = row.session.page_url || "";
    if (page.startsWith("sms:") && page !== business) continue;
    // Only a provider-backed visitor message counts as an incoming SMS.
    const id = row.client_message_id;
    const incoming = row.sender === "visitor" && row.twilio_message_sid && id === "sms-in:" + row.twilio_message_sid;
    const team = row.sender === "owner" && id.startsWith("crm-out:");
    const assistant = row.sender === "system" && id.startsWith("sms-out:") && page === business;
    if (incoming || team || assistant) items.push({
      at:row.created_at, direction:incoming ? "inbound" : "outbound", text:messageText(row.body)
    });
  }
  return {items, more:rows.length > pageSize};
}

async function calls(phone, offset) {
  const variants = [phone, phone.slice(1), phone.slice(2)].join(",");
  const query = new URLSearchParams({
    select:"call_started_at,event_timestamp,created_at,caller_phone,recipient_phone,call_direction,call_status,call_duration_seconds",
    or:"(caller_phone.in.(" + variants + "),recipient_phone.in.(" + variants + "))",
    order:"created_at.desc,conversation_id.desc", limit:pageSize + 1, offset
  });
  const rows = await db.request(callTable + "?" + query);
  const items = rows.slice(0,pageSize).map(toClientCall).filter(call => call.callbackPhone === phone)
    .map(({calledAt:at, durationSeconds, direction, status}) => {
      if (/^(connecting|dialing)$/i.test(status) && Date.parse(at) < Date.now() - 180000) status = "not connected";
      return {at, durationSeconds, direction, status:String(status).slice(0,40)};
    });
  return {items, more:rows.length > pageSize};
}

async function handle(request, response, context, verify) {
  if (!context.canManage) throw db.fail("Only the assigned shift leader can contact this customer.",403);
  const body = request.method === "POST" ? await readJsonBody(request,12288) : {action:"history"};
  if (!body || typeof body !== "object" || Array.isArray(body)) throw db.fail("Invalid contact request.",400);
  const {booking, taskId, visit, employeeId, web, session} = context;
  const phone = destination(booking);
  const customerName = booking.client_name || "Customer";
  // Fail closed if the contact changed between opening the thread and sending.
  const contact = digest(JSON.stringify([taskId,phone,customerName]));
  if (body.action === "history") {
    const {channel="texts", offset=0} = body;
    if (!["texts","calls"].includes(channel) || !Number.isSafeInteger(offset) || offset < 0) throw db.fail("Invalid history request.",400);
    const history = await (channel === "texts" ? texts : calls)(phone,offset);
    await verify();
    return json(response,200,{customerName,phone,contact, ...history, next:offset + pageSize});
  }
  if (!["text","call"].includes(body.action) || Object.keys(body).some(key => !["action","message","contact"].includes(key))) {
    throw db.fail("Invalid contact request.",400);
  }
  if (body.contact !== contact) throw changed();
  const text = body.action === "text";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (text && (!message || message.length > 1600)) throw db.fail("Enter up to 1,600 characters.",400);
  const allowed = await db.rpc("consume_staff_desk_limit", {
    bucket_key:digest("staff-contact:" + body.action + ":" + employeeId), maximum:text ? 40 : 12
  });
  if (!allowed) throw db.fail("Too many attempts. Please try again later.",429);
  await verify();
  if (text) {
    try {
      const beforeSend = async () => {
        const [current] = await Promise.all([getBooking(taskId),verify()]);
        if (!current || current.id !== taskId || current.deletedAt || current.deleted_at ||
            /^(cancelled|canceled|deleted)$/i.test(current.status) || destination(current) !== phone ||
            current.client_name !== booking.client_name) throw changed();
      };
      await communications.sendCustomerMessage({phone,customerName,message}, {beforeSend,staffSms:true});
    } catch (error) {
      if ([401,403,404,409].includes(error.statusCode)) throw error;
      throw db.fail("Could not confirm sending. Check the conversation before trying again.",502);
    }
    return json(response,200,{ok:true});
  }
  const id = randomBytes(16).toString("hex");
  const {token} = await createStaffVoiceToken(id);
  await verify();
  await communications.startCustomerCall({phone,customerName,sourceLabel:"Shift leader call from Staff Desk"}, {
    id:"STAFF-CALL-" + id,
    metadata:{source:"staff_desk",source_type:"booking",source_id:taskId,visit,employee_id:employeeId,
      web, session_binding:digest(session)}
  });
  return json(response,200,{token});
}

async function claimDial(id, sid, fromNumber) {
  if (!callSid.test(sid) || !/^[0-9a-f]{32}$/.test(id)) return null;
  const path = callTable + "?conversation_id=eq.STAFF-CALL-" + id + "&call_status=eq.connecting";
  const [row] = await db.request(path + "&select=metadata,recipient_phone,caller_phone,call_started_at");
  const started = Date.parse(row?.call_started_at);
  if (row?.metadata?.source !== "staff_desk" || row.caller_phone !== fromNumber ||
      !Number.isFinite(started) || Date.now() - started > 120000) return null;
  let phone;
  try {
    phone = destination(await require("./_staff-desk").dialBooking(row.metadata));
  } catch { return null; }
  if (phone !== row.recipient_phone) return null;
  // The conditional write consumes the grant even for simultaneous connections.
  const {session_binding, ...metadata} = row.metadata;
  const claimed = await db.request(path + "&select=conversation_id", {
    method:"PATCH", body:JSON.stringify({call_status:"dialing", metadata:{...metadata, parent_sid:sid}})
  });
  return claimed.length === 1 ? phone : null;
}

// Twilio reports the customer leg even if the browser has already disconnected.
async function callStatus({ParentCallSid, CallStatus, CallDuration, To}) {
  if (!callSid.test(ParentCallSid) || !/^\+1\d{10}$/.test(To) ||
      !["in-progress","completed","failed","busy","canceled","no-answer"].includes(CallStatus)) return;
  const now = new Date().toISOString();
  const query = new URLSearchParams({
    "metadata->>source":"eq.staff_desk", "metadata->>parent_sid":"eq." + ParentCallSid,
    recipient_phone:"eq." + To, call_status:"in.(dialing,in-progress)"
  });
  await db.request(callTable + "?" + query,{
    method:"PATCH",headers:{Prefer:"return=minimal"},
    body:JSON.stringify({call_status:CallStatus,call_duration_seconds:Math.max(0,Math.round(Number(CallDuration)||0)),
      event_timestamp:now,updated_at:now})
  });
}

module.exports = { handle, claimDial, callStatus };
