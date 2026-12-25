const { randomUUID } = require("node:crypto");
const db = require("../booking/_additional-store");
const { json, readJsonBody } = require("../booking/_shared");

const table = "staff_desk_visit_work";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const isId = value => typeof value === "string" && uuid.test(value);
const clockActions = new Set(["on_the_way", "clock_in", "break_in", "break_out", "clock_out"]);
const photoActions = new Set(["before", "after"]);
const rows = taskId => table + "?booking_id=eq." + encodeURIComponent(taskId);
const ownRow = async ({taskId, visit, employeeId}) =>
  (await db.request(rows(taskId) + "&visit=eq." + visit + "&employee_id=eq." + employeeId))[0];

// Return only public event fields. Private object names never leave the server.
function summary(row, closed = false) {
  let started, elapsed = 0, lastClock = null;
  const events = (row?.events || []).map(({ id, at, action, note }) => {
    if (clockActions.has(action)) lastClock = id;
    if (action === "clock_in" || action === "break_out") started = Date.parse(at);
    if ((action === "break_in" || action === "clock_out") && started != null) {
      elapsed += Math.max(0, Date.parse(at) - started);
      started = null;
    }
    return { id, at, action, ...(action === "note" ? { note } : {}) };
  });
  if (started != null) elapsed += Math.max(0, Date.now() - started);
  return { phase: row?.phase || "ready", events, lastClock, closed, workedMinutes: Math.floor(elapsed / 60000) };
}

function jpeg(value) {
  const invalid = () => db.fail("Choose a valid photo up to 2.5 MB.", 400);
  if (typeof value !== "string" || value.length > 3500000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid();
  const bytes = Buffer.from(value, "base64");
  if (bytes.length < 100 || bytes.length > 2621440 || bytes.readUInt16BE(0) !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) throw invalid();
  // Only accept the bounded JPEG frames produced by the app and browser.
  let frame = false;
  for (let pos = 2; pos + 9 < bytes.length && bytes[pos] === 0xff;) {
    const tag = bytes[pos + 1], length = bytes.readUInt16BE(pos + 2);
    if (length < 2 || pos + 2 + length > bytes.length) throw invalid();
    if (tag === 0xc0 || tag === 0xc2) {
      const height = bytes.readUInt16BE(pos + 5), width = bytes.readUInt16BE(pos + 7);
      if (length < 8 || !height || !width || Math.max(height,width) > 2400) throw invalid();
      frame = true;
    }
    if (tag === 0xda && frame) return bytes;
    pos += 2 + length;
  }
  throw invalid();
}

async function storage(id, method, body) {
  if (!isId(id)) throw db.fail("Photo unavailable.",404);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  if (!key || !base) throw db.fail("Photo storage is unavailable.",503);
  const res = await fetch(base + "/storage/v1/object/staff-visit-photos/" + id + ".jpg", {
    method, headers:{ apikey:key, Authorization:"Bearer " + key, "Content-Type":"image/jpeg", "Cache-Control":"no-store" },
    body, redirect:"error", signal:AbortSignal.timeout(20000)
  });
  if (!res.ok) throw db.fail("Photo storage is unavailable. Please try again.", 503);
  if (method === "GET") return Buffer.from(await res.arrayBuffer());
}

async function readPhoto(row, eventId) {
  const event = row?.events.find(item => item.id === eventId && photoActions.has(item.action));
  if (!event) throw db.fail("Photo unavailable.",404);
  return storage(event.photo, "GET");
}

function showPhoto(response, bytes) {
  response.statusCode = 200;
  response.setHeader("Content-Type","image/jpeg");
  response.setHeader("X-Content-Type-Options","nosniff");
  response.setHeader("Content-Disposition",'inline; filename="visit-photo.jpg"');
  return response.end(bytes);
}

async function save(context, body) {
  const { taskId, visit, employeeId, session, web } = context;
  const { action, lastClock = null } = body;
  if (!isId(body.id) || (lastClock !== null && !isId(lastClock)) ||
    !(clockActions.has(action) || action === "note" || photoActions.has(action))) throw db.fail("Invalid visit update.",400);
  const id = body.id.toLowerCase();
  const note = action === "note" && typeof body.note === "string" ? body.note.trim() : null;
  if (action === "note" && (!note || note.length > 2000 || note.includes("\0"))) {
    throw db.fail("Enter a note of up to 2,000 characters.",400);
  }
  let photo = null;
  if (photoActions.has(action)) {
    const bytes = jpeg(body.image);
    const prior = await ownRow(context);
    if (prior?.events.some(e => e.id === id)) return summary(prior);
    if (prior?.events.filter(e => e.action === action).length >= 200) throw db.fail("Photo limit reached.");
    photo = randomUUID();
    await storage(photo,"POST",bytes);
  }
  const discard = () => storage(photo,"DELETE").catch(() => console.error("Unlinked Staff Desk photo cleanup failed."));
  try {
    const row = await db.rpc("staff_desk_log_work", {
      p_booking:taskId, p_visit:Number(visit), p_employee:employeeId, p_session:session, p_web:web,
      p_id:id, p_action:action, p_note:note, p_photo:photo, p_last_clock:lastClock
    });
    if (photo && !row.events.some(e => e.photo === photo)) await discard();
    return summary(row);
  } catch (error) {
    // A timeout may follow a successful commit. Only delete a known rejected upload.
    if (photo && error.statusCode === 409) await discard();
    throw error;
  }
}

async function cleaner(request, response, context, verify) {
  const closed = context.booking.status === "Completed";
  if (request.method === "POST") {
    if (closed) throw db.fail("This visit is complete.");
    const body = await readJsonBody(request,3600000);
    const data = await save(context, body || {});
    await verify();
    return json(response,200,data);
  }
  const row = await ownRow(context);
  const image = request.query.operation === "visit-photo" ? await readPhoto(row,request.query.eventId) : null;
  await verify();
  return image ? showPhoto(response,image) : json(response,200,summary(row,closed));
}

async function admin(request, response) {
  const { taskId, operation, employeeId, visit, eventId } = request.query;
  if (operation === "visit-photo") {
    if (typeof employeeId !== "string" || !/^IMAN-\d{6}$/.test(employeeId) || !["1","2"].includes(visit)) throw db.fail("Invalid visit.",400);
    return showPhoto(response,await readPhoto(await ownRow({taskId,employeeId,visit}), eventId));
  }
  const data = await db.request(rows(taskId) + "&select=*,staff_desk_employees(name)&order=visit.asc,employee_id.asc");
  return json(response,200,{ work:data.map(row => ({
    employeeId:row.employee_id, employeeName:row.staff_desk_employees?.name, visit:row.visit, ...summary(row)
  })) });
}
module.exports = { cleaner, admin };
