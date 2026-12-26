const { createHmac, randomUUID } = require("node:crypto");
const db = require("../booking/_additional-store");
const { json, readJsonBody } = require("../booking/_shared");
const pricing = require("./_visit-pricing");

const table = "staff_desk_visit_work";
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const isId = value => typeof value === "string" && uuid.test(value);
const clockActions = new Set(["clock_in", "break_in", "break_out", "clock_out"]);
const photoActions = new Set(["before", "after"]);
const videoActions = new Set(["before_video", "after_video"]);
const rows = taskId => table + "?booking_id=eq." + encodeURIComponent(taskId);
const shiftRow = async ({taskId, visit}, owner) =>
  (await db.request(rows(taskId) + "&visit=eq." + visit + (owner ? "&employee_id=eq." + owner : "")))[0];

const steps = {
  optional:["Not clocked in", "Clock in with the booked plan or do a walkthrough first."],
  skipped:["Booked plan", "The shift has started."],
  required:["Arrival walkthrough", "Check the home, extras and conditions against the quote before clocking in."],
  pending:["Waiting for the customer", "Follow the original plan until the customer approves a change."],
  processing:["Confirming approval", "Wait for the customer’s approval to finish processing."],
  failed:["Review link undelivered", "Contact the office before clocking in."],
  expired:["Review link expired", "No customer decision was received. Contact the office before clocking in."],
  outdated:["Booking changed", "The previous walkthrough is out of date. Contact the office before clocking in."],
  matched:["Walkthrough complete", "Everything matches the booked plan."],
  approved:["Customer approved the recommended plan", "Follow the updated scope and work time."],
  kept:["Customer kept the original plan", "Follow the booked time and the customer’s priorities."],
  exempt:["Not clocked in", "Start the team clock when you arrive."]
};

// The clock and the display use the same decision. Never accept a status,
// exemption, or booking snapshot supplied by a phone or browser.
async function walkthrough(context, start = null) {
  const {booking, visit, employeeId, session, web} = context;
  const {schedule, service, estimate, phone, email, client_name, address} = booking;
  const result = await db.rpc("staff_desk_walkthrough", {
    p_booking:booking.id, p_visit:Number(visit), p_version:pricing.fingerprint(booking),
    p_editable:visit === "1" && pricing.editable(booking),
    p_start:start && {employee:employeeId, session, web, id:start.id, lastClock:start.lastClock, confirmPending:start.confirmPending === true,
      expected:{schedule, service, estimate, phone, email, client_name, address}}
  });
  if (start) return result;
  const [title, detail] = steps[result.status];
  return {status:result.status, canStart:result.canStart, title, detail};
}

// Contact details belong to an opened, authorized visit, never the schedule feed.
function customerContact({phone,email}) {
  return {
    phone: typeof phone === "string" ? phone.trim() : "",
    email: typeof email === "string" ? email.trim() : ""
  };
}

async function withWalkthrough(context, work) {
  if (!work.closed && ["ready","traveling"].includes(work.phase)) {
    work.walkthrough = await walkthrough(context);
  } else if (!work.closed && context.visit === "1" && pricing.eligible(context.booking)) {
    const plan = await walkthrough(context);
    work.canViewWalkthrough = ["matched","approved","kept","pending","processing","expired"].includes(plan.status);
    if (["approved","kept","pending","processing","expired","failed","outdated"].includes(plan.status)) {
      const detail = plan.status === "processing" ? "Keep working on the original plan while approval is processed." :
        ["expired","failed","outdated"].includes(plan.status) ? "Keep to the original plan and contact the office." : plan.detail;
      work.plan = {status:plan.status,title:plan.title,detail};
    }
  }
  return {...work,canManage:true,customer:customerContact(context.booking)};
}

// Activity lists include no file references. Media access is authorized on demand.
function summary(row, closed = false) {
  const preparation = {};
  let started, elapsed = 0, lastClock = null;
  const events = (row?.events || []).map(({ id, at, action, note, finalWalkthrough }) => {
    if (action === "prep") {
      const [step,checked] = note.split(":");
      preparation[step] = checked === "1";
      return null;
    }
    if (clockActions.has(action)) lastClock = id;
    if (action === "clock_in" || action === "break_out") started = Date.parse(at);
    if ((action === "break_in" || action === "clock_out") && started != null) {
      elapsed += Math.max(0, Date.parse(at) - started);
      started = null;
    }
    return { id, at, action, ...(action === "note" ? { note } : {}),
      ...(action === "clock_out" && finalWalkthrough ? { finalWalkthrough } : {}) };
  });
  if (started != null) elapsed += Math.max(0, Date.now() - started);
  return { phase: row?.phase || "ready",
    ...(row?.completion ? {checklistStatus:row.completion.outdated ? "outdated" : row.completion.submittedAt ? "submitted" : "draft"} : {}), preparation, events:events.filter(Boolean), lastClock, closed, workedMinutes: Math.floor(elapsed / 60000) };
}

function jpeg(value) {
  const invalid = () => db.fail("Choose a valid photo up to 2.5 MB.", 400);
  if (typeof value !== "string" || value.length > 3500000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw invalid();
  return validateJpeg(Buffer.from(value, "base64"));
}

function validateJpeg(bytes) {
  const invalid = () => db.fail("Choose a valid photo up to 2.5 MB.", 400);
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

async function validateVideo(bytes) {
  const { Input, BufferSource, MP4 } = require("mediabunny");
  const invalid = () => db.fail("Choose an MP4 video up to 60 seconds and 24 MB.",400);
  if (!bytes.length || bytes.length > 25165824) throw invalid();
  const input = new Input({source:new BufferSource(bytes),formats:[MP4]});
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video || await input.getPrimaryAudioTrack() || await video.getCodec() !== "avc" || !await video.getCodedWidth() || !await video.getCodedHeight()) throw invalid();
    const duration = await input.computeDuration();
    if (!(duration > 0 && duration <= 60)) throw invalid();
  } catch { throw invalid(); }
  finally { input.dispose(); }
}

// Only the server has storage credentials. Each signed URL grants one operation on one object.
async function storage(id, method, body, video = false) {
  if (!isId(id)) throw db.fail("File unavailable.",404);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const unavailable = () => db.fail("File storage is unavailable. Please try again.",503);
  if (!key || !base) throw unavailable();
  const path = video ? "staff-visit-videos/" + id + ".mp4" : "staff-visit-photos/" + id + ".jpg";
  const prefix = method === "prepare" ? "upload/sign/" : method === "watch" ? "sign/" : "";
  const route = "/object/" + prefix + path;
  const res = await fetch(base + "/storage/v1" + route, {
    method:prefix ? "POST" : method,
    headers:{ apikey:key, Authorization:"Bearer " + key, "Content-Type":prefix ? "application/json" : video ? "video/mp4" : "image/jpeg", "Cache-Control":"no-store" },
    body:prefix ? JSON.stringify(method === "watch" ? {expiresIn:180} : {}) : body,
    redirect:"error", signal:AbortSignal.timeout(20000)
  });
  if (!res.ok) throw unavailable();
  if (prefix) {
    const data = await res.json();
    const url = method === "watch" ? data.signedURL : data.url;
    if (typeof url !== "string" || !url.startsWith(route + "?token=")) throw unavailable();
    return base + "/storage/v1" + url;
  }
  if (method === "GET") return Buffer.from(await res.arrayBuffer());
}

async function readVideo(row, eventId) {
  const event = row?.events.find(item => item.id === eventId && videoActions.has(item.action));
  if (!event) throw db.fail("Video unavailable.",404);
  return {url:await storage(event.video, "watch", undefined, true)};
}

// An interrupted PUT or lost reply can be retried without creating a second file.
// Never accept a bucket, object name or employee ID from the client.
function mediaKey({taskId,visit,employeeId},action,id) {
  const digest = createHmac("sha256",process.env.SUPABASE_SERVICE_ROLE_KEY)
    .update(JSON.stringify(["visit-media",taskId,visit,employeeId,action,id])).digest("hex");
  return [digest.slice(0,8),digest.slice(8,12),digest.slice(12,16),digest.slice(16,20),digest.slice(20,32)].join("-");
}

async function media(context, {media,action,ids}) {
  const video = videoActions.has(action);
  if ((!video && !photoActions.has(action)) || !["prepare","complete"].includes(media) ||
      !Array.isArray(ids) || !ids.length || ids.length > (media === "complete" || video ? 1 : 4) ||
      !ids.every(isId)) throw db.fail("Invalid upload.",400);
  ids = ids.map(id=>id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw db.fail("Duplicate upload.",400);
  const events = (await shiftRow(context))?.events || [];
  const pending = ids.filter(id => {
    const existing = events.find(e=>e.id === id);
    if (existing && existing.action !== action) throw db.fail("This update ID is already in use.");
    return !existing;
  });
  if (media === "prepare") {
    if (events.filter(e=>e.action === action).length + pending.length > (video ? 10 : 200)) {
      throw db.fail("You can upload up to " + (video ? "10 videos" : "200 photos") + " for each stage.");
    }
    if (pending.length && !await db.rpc("consume_staff_desk_limit", {
      bucket_key:"media:" + context.employeeId + (video ? ":video" : ":photo"), maximum:video ? 80 : 600
    })) throw db.fail("Too many uploads. Try again in 15 minutes.",429);
    const uploads = await Promise.all(ids.map(async id => pending.includes(id)
      ? {id,url:await storage(mediaKey(context,action,id),"prepare",undefined,video)} : {id,saved:true}));
    return {uploads};
  }

  if (!pending.length) return {saved:true};
  const {taskId,visit,employeeId,session,web} = context;
  const id = pending[0], object = mediaKey(context,action,id);
  const bytes = await storage(object,"GET",undefined,video);
  try {
    if (video) await validateVideo(bytes);
    else validateJpeg(bytes);
    const row = await db.rpc("staff_desk_log_work", {
      p_booking:taskId, p_visit:Number(visit), p_employee:employeeId, p_session:session, p_web:web,
      p_id:id, p_action:action, p_note:null, p_photo:object, p_last_clock:null
    });
    if (!row.events.some(e=>e.id === id && e.action === action && (video ? e.video : e.photo) === object)) {
      throw db.fail("This update ID is already in use.");
    }
    return {saved:true};
  } catch (error) {
    // A repeated request might already have committed. Never discard linked files.
    if ([400,409].includes(error.statusCode)) {
      const latest = await shiftRow(context);
      if (!latest?.events.some(e=>e.photo === object || e.video === object)) {
        await storage(object,"DELETE",undefined,video).catch(()=>console.error("Unlinked visit media cleanup failed."));
      }
    }
    throw error;
  }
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

function finalReview(answer) {
  const outcome = answer?.outcome;
  if (!["not_completed", "satisfied", "concerns"].includes(outcome)) {
    throw db.fail("Answer the final walkthrough questions before clocking out. Refresh Staff Desk if you don't see them.",400);
  }
  if (outcome !== "concerns") return {outcome};
  const steps = typeof answer.steps === "string" ? answer.steps.trim() : "";
  if (!steps || steps.length > 2000 || steps.includes("\0")) {
    throw db.fail("Describe the concerns and the steps you took in up to 2,000 characters.",400);
  }
  return {outcome, steps};
}

async function save(context, body) {
  const { taskId, visit, employeeId, session, web } = context;
  const { action, lastClock = null } = body;
  if (!isId(body.id) || (lastClock !== null && !isId(lastClock)) ||
    !(clockActions.has(action) || action === "prep" || action === "note" || action === "edit_note" || photoActions.has(action))) throw db.fail("Invalid visit update.",400);
  const id = body.id.toLowerCase();
  if (action === "clock_in") return summary(await walkthrough(context,{id,lastClock,confirmPending:body.confirmPending}));
  if (action === "clock_out") {
    return summary(await db.rpc("staff_desk_clock_out", {
      p_booking:taskId, p_visit:Number(visit), p_employee:employeeId, p_session:session, p_web:web,
      p_id:id, p_last_clock:lastClock, p_final:finalReview(body.finalWalkthrough)
    }));
  }
  const note = ["note","edit_note","prep"].includes(action) && typeof body.note === "string" ? body.note.trim() : null;
  if (action === "prep" && !/^(access|supplies|arrival):[01]$/.test(note)) throw db.fail("Invalid preparation step.",400);
  if (["note","edit_note"].includes(action) && (!note || note.length > 2000 || note.includes("\0"))) {
    throw db.fail("Enter a note of up to 2,000 characters.",400);
  }
  if (action === "edit_note") {
    if (!isId(body.noteId) || typeof body.previousNote !== "string" || body.previousNote.length > 2000 ||
        body.previousNote.includes("\0")) throw db.fail("Open a saved work note to edit it.",400);
    return summary(await db.rpc("staff_desk_edit_note", {
      p_booking:taskId, p_visit:Number(visit), p_employee:employeeId, p_session:session, p_web:web,
      p_note_id:body.noteId, p_previous:body.previousNote, p_note:note
    }));
  }
  let photo = null;
  if (photoActions.has(action)) {
    const bytes = jpeg(body.image);
    const prior = await shiftRow(context);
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
  if (!context.canManage) {
    if (request.method !== "GET" || request.query.operation !== "visit-work") {
      throw db.fail("Only the assigned shift leader can manage this visit.",403);
    }
    const row = await shiftRow(context);
    // Today's assignment can differ from the roster saved at clock-in.
    // Never project a previous team's hours onto a newly assigned cleaner.
    const credited = row?.credited_employee_ids?.includes(context.employeeId);
    const events = credited ? row.events.filter(event => clockActions.has(event.action))
      .map(({id,action,at}) => ({id,action,at})) : [];
    const {phase,workedMinutes} = summary(credited ? {phase:row.phase,events} : null);
    await verify();
    return json(response,200,{canManage:false,phase,workedMinutes,closed:closed || (row?.phase === "done" && !credited),
      events,lastClock:null});
  }
  if (request.method === "POST") {
    const body = await readJsonBody(request,3600000);
    if (["checklist","save_checklist","submit_checklist"].includes(body?.action)) {
      const data = await require("./_completion").handle(context,await shiftRow(context),body);
      await verify();
      return json(response,200,data);
    }
    if (closed) throw db.fail("This visit is complete.");
    const data = body?.media ? await media(context,body) : await withWalkthrough(context,await save(context, body || {}));
    await verify();
    return json(response,200,data);
  }
  const row = await shiftRow(context);
  if (request.query.operation === "visit-video") {
    const video = await readVideo(row,request.query.eventId);
    await verify();
    return json(response,200,video);
  }
  const image = request.query.operation === "visit-photo" ? await readPhoto(row,request.query.eventId) : null;
  const data = image ? null : await withWalkthrough(context,summary(row,closed));
  await verify();
  return image ? showPhoto(response,image) : json(response,200,data);
}

async function admin(request, response) {
  const { taskId, operation, employeeId, visit, eventId } = request.query;
  if (operation === "visit-photo" || operation === "visit-video") {
    if (typeof employeeId !== "string" || !/^IMAN-\d{6}$/.test(employeeId) || !["1","2"].includes(visit)) throw db.fail("Invalid visit.",400);
    const row = await shiftRow({taskId,visit},employeeId);
    if (operation === "visit-video") return json(response,200,await readVideo(row,eventId));
    return showPhoto(response,await readPhoto(row,eventId));
  }
  const data = await db.request(rows(taskId) + "&select=*,staff_desk_employees(name)&order=visit.asc,employee_id.asc");
  const credits = data.some(row => row.phase === "done") ? await db.request(
    "staff_desk_shift_credits?booking_id=eq." + encodeURIComponent(taskId) + "&order=visit.asc,employee_id.asc") : [];
  return json(response,200,{ work:data.map(row => ({
    ...(row.completion && !row.completion.outdated ? { completion:row.completion } : {}),
    credits:credits.filter(c => c.visit === row.visit).map(c => ({
      employeeId:c.employee_id, employeeName:c.employee_name, workedMinutes:c.worked_minutes
    })),
    employeeId:row.employee_id, employeeName:row.staff_desk_employees?.name, visit:row.visit, ...summary(row)
  })) });
}
module.exports = { cleaner, admin };
