const { verifyRetellWebhook, supabaseRequest, buildManualCallRow } = require("./_shared");
const { normalizePhoneNumber, trySendFormSubmissionNotification } = require("../_form-notifications");

function field(value, limit) {
  if (typeof value !== "string" || /[{}]/.test(value)) return "";
  return value.replace(/[\s\0]+/g, " ").trim().slice(0, limit);
}

function callbackFields(args, call) {
  const firstName = field(args.first_name, 80);
  const lastName = field(args.last_name, 80);
  const zip = field(args.zip, 6);
  const number = field(args.phone, 32);
  const phone = normalizePhoneNumber(number);
  if (!firstName || !lastName || !/^\d{5}$/.test(zip) ||
      !/^\+?[\d(). -]+$/.test(number) || !/^\+1\d{10}$/.test(phone) ||
      [call.to_number, process.env.TWILIO_FROM_NUMBER].some(value => normalizePhoneNumber(value) === phone)) {
    return null;
  }
  return {
    "First Name": firstName, "Last Name": lastName, "Phone Number": phone,
    "ZIP Code": zip, "How can we help?": field(args.message, 1200)
  };
}

async function saveCallback(call, fields) {
  const name = fields["First Name"] + " " + fields["Last Name"];
  const phone = fields["Phone Number"];
  const zip = fields["ZIP Code"];
  const message = fields["How can we help?"];
  const row = buildManualCallRow({
    callId: call.call_id, callerName: name, callerPhone: call.from_number,
    recipientPhone: call.to_number, agentId: call.agent_id, summary: message,
    callbackNotes: [`ZIP code: ${zip}`, message].filter(Boolean).join("\n")
  }, {
    source: "retell_failed_transfer", rawEventType: "retell_callback_request",
    callStatus: "callback_pending", callType: "Phone call request",
    transferRequested: true, callbackRequested: true
  });
  // Keep the confirmed callback number separate from the incoming caller ID.
  const callback = Object.assign(row.metadata.iman_callback, { name, phone, zip, message });
  const table = "receptionist_call_logs";
  const inserted = await supabaseRequest(table, "?on_conflict=conversation_id", {
    method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify(row)
  });
  if (inserted.length) return true;

  // An earlier transfer event can already have created the call history row.
  // Claim it only once, even if Retell repeats the function request.
  const query = `?conversation_id=eq.${encodeURIComponent(call.call_id)}`;
  const [existing] = await supabaseRequest(table, query + "&select=metadata");
  if (!existing) throw new Error("Call record unavailable");
  if (existing.metadata?.iman_callback?.requested) return false;
  const updated = await supabaseRequest(table, query + "&metadata->iman_callback->>requested=is.null", {
    method: "PATCH", headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      transfer_requested: true, metadata: { ...existing.metadata, iman_callback: callback },
      updated_at: row.updated_at
    })
  });
  if (updated.length) return true;
  const [latest] = await supabaseRequest(table, query + "&select=metadata");
  if (latest?.metadata?.iman_callback?.requested) return false;
  throw new Error("Callback was not saved");
}

async function submitVoiceCallback(request) {
  let payload;
  try {
    payload = await verifyRetellWebhook(request);
  } catch (error) {
    return { status: error.statusCode || 401, body: { ok: false, error: "Cannot verify the call." } };
  }
  const { call, args, name } = payload || {};
  if (name !== "request_phone_call" || call?.call_type !== "phone_call" || call.direction !== "inbound" ||
      !/^[\w-]{1,200}$/.test(call.call_id || "") || args?.callback_confirmed !== true) {
    return { status: 400, body: { ok: false, error: "A confirmed inbound callback request is required." } };
  }
  const fields = callbackFields(args, call);
  if (!fields) return { status: 422, body: { ok: false, error: "Check the name, callback number and ZIP code." } };
  let created;
  try {
    created = await saveCallback(call, fields);
  } catch {
    return { status: 503, body: { ok: false, error: "Unable to save the request." } };
  }
  if (created) {
    const sms = await trySendFormSubmissionNotification({
      source: "Phone call request", eventLabel: "submitted", fields,
      summaryLines: ["Caller requested a callback when a representative is available."],
      pageUrl: "https://www.imancleaningservice.com/crm.html"
    });
    if (sms.status !== "sent") console.warn("Callback saved in CRM. Owner alert unavailable.", sms.status);
  }
  return { status: 200, body: { ok: true, submitted: true } };
}

module.exports = { submitVoiceCallback };
