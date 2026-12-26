const crypto = require("node:crypto");
const { promisify } = require("node:util");
const db = require("../booking/_additional-store");
const { buildCleanerAssignmentSms, canNotifyPair, pairKey } = require("./_assignment-text");
const communications = require("./_communications");
const { visitText, withoutContact } = require("../booking/_staff-text");
const { getBooking, json, readJsonBody } = require("../booking/_shared");
const { load: loadQuote } = require("./_quote-admin");
const { hydrate: hydrateWalkthrough } = require("./_walkthroughs");
const { validEmail, requestAddress } = require("../account/_shared");

const scrypt = promisify(crypto.scrypt);
const employees = "staff_desk_employees";
const assignments = "staff_desk_assignments";
const origin = "https://www.imancleaningservice.com";
const cookieName = "__Secure-iman_staff";
const isWeb = request => request.headers?.["x-staff-desk"] === "web";
const clearSessions = { session_hash: null, session_expires_at: null, web_session_hash: null, web_session_expires_at: null };
function setWebSession(response, value) {
  response.setHeader("Set-Cookie", `${cookieName}=${value}; Path=/api/crm/staff-desk; Secure; HttpOnly; SameSite=Strict${value ? "" : "; Max-Age=0"}`);
}
const denied = () => db.fail("Employee ID or password was not accepted.", 401);
const hash = (value, algorithm = "sha256") => crypto.createHash(algorithm).update(value).digest("hex");
const token = () => crypto.randomBytes(32).toString("base64url");
const validEmployeeId = value => typeof value === "string" && /^IMAN-\d{6}$/.test(value);
const validToken = value => typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
const employeeId = value => String(value || "").trim().toUpperCase();
const expiry = hours => new Date(Date.now() + hours * 3600000).toISOString();
const eq = (field, value) => `${field}=eq.${encodeURIComponent(value)}`;
const first = async path => (await db.request(path))[0];
const account = id => first(`${employees}?${eq("id", id)}`);
const write = (path, method, body, prefer = "return=representation") =>
  db.request(path, { method, headers: { Prefer: prefer }, body: JSON.stringify(body) });

// Keep the employee role on the wire for existing mobile clients. All Staff Desk
// accounts have cleaner access, regardless of any previously stored role.
const staffRole = "employee";
function publicEmployee(row) {
  return { id: row.id, name: row.name, role: staffRole, isShiftLeader: row.is_shift_leader === true, email: row.email, active: row.active, hasPassword: Boolean(row.password_hash) };
}

async function throttle(request, operation, id) {
  const address = requestAddress(request);
  const allowed = await db.rpc("consume_staff_desk_limit", { bucket_key: hash(`${operation}:ip:${address}`), maximum: 40 });
  if (!allowed) throw db.fail("Too many attempts. Try again in 15 minutes.", 429);
  if (id && !await db.rpc("consume_staff_desk_limit", { bucket_key: hash(`${operation}:employee:${id}`), maximum: operation === "recover" ? 4 : 12 })) {
    throw db.fail("Too many attempts. Try again in 15 minutes.", 429);
  }
}

function normalizePassword(input) {
  return typeof input === "string" && input.length <= 512 ? input.normalize("NFC") : "";
}

async function derive(password, salt) {
  return scrypt(password, salt, 64, { N: 65536, r: 8, p: 2, maxmem: 96 * 1024 * 1024 });
}

async function passwordHash(password, row) {
  if ([...password].length < 15) throw db.fail("Choose a password with at least 15 characters.", 400);
  const lower = password.toLowerCase();
  if ([row.id, row.email, row.name].some(value => lower === value.toLowerCase())) {
    throw db.fail("Choose a password different from your employee details.", 400);
  }
  const digest = hash(password, "sha1").toUpperCase();
  const result = await fetch(`https://api.pwnedpasswords.com/range/${digest.slice(0, 5)}`, {
    headers: { "Add-Padding": "true" }, signal: AbortSignal.timeout(5000)
  });
  if (!result.ok) throw db.fail("Password screening is temporarily unavailable. Try again shortly.", 503);
  if ((await result.text()).split(/\r?\n/).some(line => {
    const [suffix, count] = line.split(":");
    return suffix === digest.slice(5) && Number(count) > 0;
  })) throw db.fail("This password appeared in a data breach. Choose a different password.", 400);
  const salt = token();
  return `${salt}:${(await derive(password, salt)).toString("hex")}`;
}

async function sendSetupLink(row) {
  const code = token();
  const updated = await write(`${employees}?${eq("id", row.id)}&active=eq.true`, "PATCH",
    { setup_hash: hash(code), setup_expires_at: expiry(row.password_hash ? 1 : 48) });
  if (!updated?.length) throw db.fail("Employee account is inactive.", 409);
  const { gmail, config } = require("../quote/_shared").getGoogleClients();
  const url = `${origin}/staff-desk-password.html#${code}`;
  const message = [
    `From: ${config.emailFrom}`, `To: ${row.email}`, "Subject: Set your IMAN Staff Desk password",
    "MIME-Version: 1.0", 'Content-Type: text/plain; charset="UTF-8"', "",
    `Your IMAN Staff Desk Employee ID is ${row.id}.`,
    `Choose your password using this one-time link: ${url}`,
    `Afterward, sign in to the app or open ${origin}/staff-desk in your browser.`,
    "If you did not expect this message, contact IMAN Cleaning Service."
  ].join("\r\n");
  await gmail.users.messages.send({ userId: "me", requestBody: { raw: Buffer.from(message).toString("base64url") } });
}

function sessionHash(request) {
  const bearer = isWeb(request)
    ? (request.headers.cookie || "").split(/;\s*/).find(item => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1)
    : /^Bearer (.+)$/.exec(request.headers?.authorization || "")?.[1];
  if (!validToken(bearer)) throw denied();
  return hash(bearer);
}

function sessionFilter(request) {
  const key = isWeb(request) ? "web_session" : "session";
  return `${eq(key + "_hash", sessionHash(request))}&active=eq.true&${key}_expires_at=gt.${encodeURIComponent(new Date().toISOString())}`;
}

async function currentEmployee(request) {
  const row = await first(`${employees}?${sessionFilter(request)}&select=id,is_shift_leader`);
  if (!row || (isWeb(request) && row.id !== request.headers["x-employee-id"])) throw denied();
  return row;
}

// teamHours is time on site per visit. The calendar reservation includes a
// buffer, and labor hours may span multiple cleaners and both visit dates.
function visitMinutes(estimate = {}) {
  const positive = value => (typeof value === "string" || typeof value === "number") &&
    Number.isFinite(Number(value)) && Number(value) > 0;
  const perVisit = [estimate.teamHours, estimate.hours].find(positive);
  const labor = [estimate.laborHours, estimate.manHours].find(positive);
  const hours = perVisit ?? (labor && positive(estimate.cleanerCount)
    ? labor / estimate.cleanerCount / (estimate.secondVisitSchedule ? 2 : 1) : null);
  const minutes = Math.round(hours * 60);
  return Number.isSafeInteger(minutes) && minutes > 0 ? minutes : null;
}

function bookingView(row) {
  const { arrivalPreference, secondVisitSchedule } = row.estimate || {};
  // Never send the CRM notes summary. It contains pricing and labor details.
  // Older apps use Completed to exclude finished visits from Upcoming.
  return {
    id: row.id, clientName: withoutContact(row.client_name), service: visitText(withoutContact(row.service)), serviceLabel: visitText(withoutContact(row.service_label)),
    ...(row.status === "Completed" ? { status: "Completed" } : {}),
    schedule: row.schedule, durationMinutes: visitMinutes(row.estimate || {}), address: withoutContact(row.address),
    estimate: { arrivalPreference: arrivalPreference && {
      windowLabel: visitText(withoutContact(arrivalPreference.windowLabel)), flexible: arrivalPreference.flexible,
      confirmationStatus: arrivalPreference.confirmationStatus
    }, secondVisitSchedule }
  };
}

async function getWalkthrough(id) {
  try {
    const { drive, record } = await loadQuote("custom", id);
    if (record.formFields?.["Request Type"] !== "Commercial walkthrough") {
      return null;
    }
    return hydrateWalkthrough(drive, record);
  } catch (error) {
    if (error.statusCode === 404) return null;
    throw error;
  }
}

function walkthroughView(row) {
  const { preferredDate, preferredTime, confirmation } = row.walkthrough;
  return { id: row.id, businessName: withoutContact(row.businessName), customerName: withoutContact(row.customerName), address: withoutContact(row.address),
    status: row.status, walkthrough: { preferredDate, preferredTime,
      confirmation: confirmation && { date: confirmation.date, time: confirmation.time } } };
}

async function assignedRows(id) {
  const rows = [];
  for (let offset = 0; ; offset += 250) {
    const page = await db.request(`${assignments}?select=kind,task_id&employee_ids=cs.{${id}}&order=kind,task_id&limit=250&offset=${offset}`);
    rows.push(...page);
    if (page.length < 250) return rows;
  }
}

function checkTask({ kind, taskId }) {
  if (!["booking", "walkthrough"].includes(kind) || typeof taskId !== "string" || !/^[\w-]{1,100}$/.test(taskId)) {
    throw db.fail("Invalid assignment.", 400);
  }
}

const teamPath = taskId => `${assignments}?kind=eq.booking&${eq("task_id",taskId)}`;
async function teamOverview(taskId) {
  checkTask({kind:"booking",taskId});
  const team = await first(teamPath(taskId) + "&select=leader_id,employee_ids,notice_status");
  const ids = team?.employee_ids || [];
  const people = ids.length ? await db.request(`${employees}?id=in.(${ids.join(",")})&select=id,name,active,is_shift_leader&order=name.asc,id.asc`) : [];
  const leader = people.find(person => person.id === team.leader_id && person.active && person.is_shift_leader);
  return {count:ids.length, leader:leader?.name || "", names:people.map(person => person.name), noticeStatus:team?.notice_status || ""};
}

async function requireUnstaffed(taskId) {
  checkTask({kind:"booking",taskId});
  const team = await first(teamPath(taskId) + "&select=employee_ids");
  if (team?.employee_ids.length) throw db.fail("The shift leader manages this visit in Staff Desk.");
}

// A change of leader alone never issues a claim. A concurrent second save of
// the same two employees cannot send another text.
async function sendPairNotice(taskId, saved) {
  if (!saved.claim) return {status:saved.changed ? "not_applicable" : "unchanged"};
  const path = teamPath(taskId) + "&" + eq("notice_id",saved.claim) + "&notice_status=eq.sending";
  let status;
  try {
    const [booking, team] = await Promise.all([getBooking(taskId),teamOverview(taskId)]);
    const manual = booking?.estimate?.assignment;
    if (!booking || !canNotifyPair(booking, team.names)) status = "not_applicable";
    else if (saved.firstTeam && manual?.customerNotification?.status === "sent" &&
        Array.isArray(manual.cleanerNames) && pairKey(manual.cleanerNames) === pairKey(team.names)) {
      status = "already_sent";
    } else {
      const beforeSend = async () => {
        if (!await first(path + "&select=task_id")) throw db.fail("Assignment changed.");
      };
      await beforeSend();
      await communications.sendCustomerMessage({
        phone:booking.phone, customerName:booking.client_name, message:buildCleanerAssignmentSms(booking,team.names)
      },{staffSms:true,beforeSend});
      status = "sent";
    }
  } catch { status = "failed"; }
  try {
    const rows = await write(path,"PATCH",{notice_status:status});
    return {status:rows.length ? status : "superseded"};
  } catch {
    // Don't repeat the SMS when its provider result could not be stored.
    return {status:"unknown"};
  }
}

async function assignmentDetails(query) {
  const { kind, taskId } = query;
  if (kind || taskId) checkTask(query);
  const [rows, assignment] = await Promise.all([
    db.request(`${employees}?select=id,name,email,active,is_shift_leader,password_hash&order=${taskId ? "name.asc,id.asc" : "id.asc"}`),
    taskId ? first(`${assignments}?${eq("kind", kind)}&${eq("task_id", taskId)}`) : null
  ]);
  return { employees: rows.map(publicEmployee), employeeIds: assignment?.employee_ids || [], leaderId: assignment?.leader_id || null };
}

const available = task => task && !task.deletedAt && !task.deleted_at && !/^(cancelled|canceled|deleted)$/i.test(task.status);

// A dial request arrives separately from Twilio, after the browser receives
// its voice token. Require the same active session, assignment and visit.
async function dialBooking({source_id:taskId, employee_id:id, visit, web, session_binding}) {
  checkTask({kind:"booking",taskId});
  if (!validEmployeeId(id) || !["1","2"].includes(visit)) throw denied();
  const key = web ? "web_session" : "session";
  const [row, assignment, booking] = await Promise.all([
    first(`${employees}?${eq("id",id)}&active=eq.true&is_shift_leader=eq.true&${key}_expires_at=gt.${encodeURIComponent(new Date().toISOString())}&select=${key}_hash`),
    first(`${assignments}?kind=eq.booking&${eq("task_id",taskId)}&employee_ids=cs.{${id}}&${eq("leader_id",id)}&select=task_id`),
    getBooking(taskId)
  ]);
  const session = row?.[key + "_hash"];
  const schedule = visit === "2" ? booking?.estimate?.secondVisitSchedule : booking?.schedule;
  if (!assignment || !session || hash(session) !== session_binding || !available(booking) ||
      booking.id !== taskId || !schedule || !Number.isFinite(Date.parse(schedule))) throw denied();
  return booking;
}

async function assignedVisit(request, response) {
  const employee = await currentEmployee(request);
  const { taskId, visit = "1" } = request.query;
  checkTask({ kind: "booking", taskId });
  if (!["1", "2"].includes(visit)) throw db.fail("Invalid visit.", 400);
  const assigned = () => first(`${assignments}?kind=eq.booking&${eq("task_id", taskId)}&employee_ids=cs.{${employee.id}}&select=task_id,leader_id`);
  const unavailable = () => db.fail("This visit is unavailable. Refresh your assignments.", 404);
  const assignment = await assigned();
  if (!assignment) throw unavailable();
  const canManage = employee.is_shift_leader === true && assignment.leader_id === employee.id;
  const restricted = () => db.fail("Only the assigned shift leader can manage this visit.",403);
  if (!canManage && (request.method !== "GET" || !["visit-work","visit-pdf"].includes(request.query.operation))) throw restricted();
  const booking = await getBooking(taskId);
  if (!available(booking) || booking.id !== taskId) throw unavailable();
  const schedule = visit === "2" ? booking.estimate?.secondVisitSchedule : booking.schedule;
  if (!schedule || !Number.isFinite(Date.parse(schedule))) throw unavailable();
  async function verify() {
    const [current, stillAssigned] = await Promise.all([currentEmployee(request), assigned()]);
    if (current.id !== employee.id) throw denied();
    if (!stillAssigned) throw unavailable();
    if (canManage && (!current.is_shift_leader || stillAssigned.leader_id !== employee.id)) throw restricted();
  }
  if (request.query.operation !== "visit-pdf") {
    const context = { taskId, visit, booking, canManage, employeeId:employee.id, session:sessionHash(request), web:isWeb(request) };
    if (request.query.operation === "visit-contact") return require("./_staff-contact").handle(request, response, context, verify);
    if (request.query.operation === "visit-quote") return require("./_visit-quote").cleaner(request, response, context, verify);
    return require("./_staff-work").cleaner(request, response, context, verify);
  }
  const { buildCleanerPdf } = require("../booking/_cleaner-pdf");
  const [currentVisit] = await require("./_visit-quote").applied([booking]);
  const pdf = await buildCleanerPdf(currentVisit, schedule, {includeContact:canManage});
  // Permissions can change while loading the booking and rendering the PDF.
  await verify();
  response.statusCode = 200;
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", 'inline; filename="IMAN-Cleaning-Visit.pdf"');
  response.setHeader("X-Content-Type-Options", "nosniff");
  return response.end(pdf);
}

async function saveAssignment(body) {
  checkTask(body);
  const { kind, taskId, employeeIds } = body;
  if (!Array.isArray(employeeIds)) throw db.fail("Invalid assignment.", 400);
  const ids = [...new Set(employeeIds)];
  if (ids.length > 20 || ids.some(id => !validEmployeeId(id))) throw db.fail("Invalid employee IDs.", 400);
  const task = kind === "booking" ? await getBooking(taskId) : await getWalkthrough(taskId);
  if (!available(task)) throw db.fail("This task is unavailable.", 404);
  const leaderId = body.leaderId || null;
  if (leaderId && (!ids.includes(leaderId) || kind !== "booking")) throw db.fail("Choose a leader from the assigned cleaners.",400);
  const saved = kind === "booking" ? await db.rpc("save_staff_desk_pair", {
    p_task_id:taskId, p_employee_ids:ids, p_leader:leaderId, p_retry:body.retryNotice === true
  }) : await db.rpc("save_staff_desk_assignment", {
    p_kind: kind, p_task_id: taskId, p_employee_ids: ids, p_manager_session: null
  });
  if (!saved) throw denied();
  if (kind === "booking") return sendPairNotice(taskId, saved);
}

async function staffDesk(request, response) {
  response.setHeader("Cache-Control", "no-store");
  try {
    const operation = request.query?.operation;
    if (isWeb(request) && request.headers.origin && request.headers.origin !== `https://${request.headers.host}`) {
      throw db.fail("Origin not allowed.", 403);
    }
    if (operation === "assignment" || operation === "assign") {
      await currentEmployee(request);
      throw db.fail("Only CRM administrators can manage assignments.", 403);
    }
    if ((request.method === "GET" && ["visit-pdf","visit-work","visit-photo","visit-video","visit-quote","visit-contact"].includes(operation)) ||
        (request.method === "POST" && ["visit-work","visit-quote","visit-contact"].includes(operation))) {
      return await assignedVisit(request, response);
    }
    if (request.method === "GET" && operation === "plan-decisions") {
      const row = await currentEmployee(request);
      if (!row.is_shift_leader) return json(response,200,{decisions:[]});
      const since = new Date(Date.now() - 24 * 3600000).toISOString();
      const records = await db.request("staff_desk_plan_decisions?" + eq("leader_id",row.id) +
        "&select=booking_id,status,decided_at&decided_at=gt." + encodeURIComponent(since) + "&order=decided_at.asc");
      return json(response,200,{decisions:records.map(r => ({
        taskId:r.booking_id, status:r.status, decidedAt:r.decided_at
      }))});
    }
    if (request.method === "GET" && operation === "tasks") {
      const row = await currentEmployee(request);
      const selected = await assignedRows(row.id);
      const bookingIds = selected.filter(task => task.kind === "booking").map(task => task.task_id);
      const quoteIds = new Set(selected.filter(task => task.kind === "walkthrough").map(task => task.task_id));
      const bookings = [];
      for (let offset = 0; offset < bookingIds.length; offset += 10) {
        bookings.push(...await Promise.all(bookingIds.slice(offset, offset + 10).map(id => getBooking(id))));
      }
      const quotes = [];
      const ids = [...quoteIds];
      for (let offset = 0; offset < ids.length; offset += 5) {
        quotes.push(...await Promise.all(ids.slice(offset, offset + 5).map(getWalkthrough)));
      }
      const visits = await require("./_visit-quote").applied(bookings);
      const [current, currentAssignments] = await Promise.all([currentEmployee(request), assignedRows(row.id)]);
      if (current.id !== row.id) throw denied();
      const currentBookings = new Set(currentAssignments.filter(task => task.kind === "booking").map(task => task.task_id));
      const currentQuotes = new Set(currentAssignments.filter(task => task.kind === "walkthrough").map(task => task.task_id));
      return json(response, 200, { employeeId: row.id, role: staffRole, isShiftLeader:current.is_shift_leader === true,
        bookings: visits.filter(item => available(item) && currentBookings.has(item.id)).map(bookingView),
        quotes: quotes.filter(item => item?.walkthrough && available(item) && currentQuotes.has(item.id)).map(walkthroughView) });
    }
    if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
    if (operation === "logout") {
      if (isWeb(request)) {
        await currentEmployee(request);
        await write(`${employees}?${sessionFilter(request)}`, "PATCH", { web_session_hash: null, web_session_expires_at: null });
        setWebSession(response, "");
      } else {
        await write(`${employees}?${sessionFilter(request)}`, "PATCH", { session_hash: null, session_expires_at: null });
      }
      return json(response, 200, { ok: true });
    }
    const body = await readJsonBody(request, 8192);
    const id = employeeId(body.employeeId);
    const password = normalizePassword(body.password);
    if (operation === "setup") {
      await throttle(request, operation);
      if (!validToken(body.token)) throw db.fail("This setup link is invalid or expired.", 400);
      const filter = `${eq("setup_hash", hash(body.token))}&active=eq.true`;
      const row = await first(`${employees}?${filter}&setup_expires_at=gt.${encodeURIComponent(new Date().toISOString())}`);
      if (!row) throw db.fail("This setup link is invalid or expired.", 400);
      const password_hash = await passwordHash(password, row);
      const updated = await write(`${employees}?${filter}&setup_expires_at=gt.${encodeURIComponent(new Date().toISOString())}`, "PATCH",
        { password_hash, setup_hash: null, setup_expires_at: null, ...clearSessions });
      if (!updated?.length) throw db.fail("This setup link is invalid or expired.", 400);
      return json(response, 200, { ok: true, employeeId: row.id });
    }
    if (!["login", "recover"].includes(operation)) return json(response, 404, { error: "Action not found." });
    const validId = validEmployeeId(id);
    await throttle(request, operation, validId ? id : "");
    const row = validId ? await account(id) : null;
    if (operation === "recover") {
      if (row?.active) {
        try { await sendSetupLink(row); } catch { console.error("Staff Desk recovery email failed."); }
      }
      return json(response, 200, { ok: true });
    }
    if (!password) throw denied();
    const [salt, expected] = (row?.password_hash || "").split(":");
    const computed = await derive(password, salt || "iman-staff-desk-invalid-credential");
    if (!row?.active || !expected || !crypto.timingSafeEqual(computed, Buffer.from(expected, "hex"))) throw denied();
    const session = token();
    const patch = isWeb(request) ? { web_session_hash: hash(session), web_session_expires_at: expiry(168) }
      : { session_hash: hash(session), session_expires_at: expiry(168) };
    const updated = await write(`${employees}?${eq("id", id)}&active=eq.true&${eq("password_hash", row.password_hash)}`,
      "PATCH", patch);
    if (!updated?.length) throw denied();
    if (isWeb(request)) setWebSession(response, session);
    return json(response, 200, { ...(isWeb(request) ? {} : { token: session }), employeeId: id, role: staffRole });
  } catch (error) {
    const code = error.statusCode || 500;
    if (request.query?.operation === "visit-contact") {
      const message = code === 502 ? "Could not confirm sending. Check the conversation before trying again."
        : code >= 500 ? "Customer contact is temporarily unavailable. Try again later." : error.message;
      return json(response,code,{error:message, status:code});
    }
    return json(response, code, { error: code >= 500 && code !== 503 ? "Staff Desk is temporarily unavailable." : error.message });
  }
}

async function adminStaffDesk(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method === "GET") {
    if (request.query?.operation === "team") return json(response,200,await teamOverview(request.query.taskId));
    if (request.query?.operation === "visit-quote") {
      checkTask({ kind:"booking", taskId:request.query.taskId });
      return json(response, 200, await require("./_visit-quote").admin(request.query.taskId));
    }
    if (["visit-work", "visit-photo", "visit-video"].includes(request.query?.operation)) {
      checkTask({ kind:"booking", taskId: request.query.taskId });
      return require("./_staff-work").admin(request, response);
    }
    return json(response, 200, await assignmentDetails(request.query || {}));
  }
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const body = await readJsonBody(request, 8192);
  if (body.operation === "assign") {
    const customerNotification = await saveAssignment(body);
    return json(response, 200, { ok: true, customerNotification });
  }
  if (body.operation === "create") {
    const name = String(body.name || "").trim();
    const email = validEmail(body.email);
    if (body.role != null && body.role !== staffRole) throw db.fail("Only cleaner accounts are available.", 400);
    if (!name || name.length > 120 || !email || /[<>,;\r\n]/.test(email)) throw db.fail("Enter a name and a valid invitation email.", 400);
    try {
      const [row] = await write(employees, "POST", { name, email, role: staffRole });
      return json(response, 200, { employee: publicEmployee(row) });
    } catch (error) {
      if (error.statusCode === 409 && error.message !== "No employee IDs remaining.") {
        throw db.fail("An employee with that email already exists.", 409);
      }
      throw error;
    }
  }
  if (!validEmployeeId(employeeId(body.employeeId))) throw db.fail("Invalid employee ID.", 400);
  const row = await account(employeeId(body.employeeId));
  if (!row) throw db.fail("Employee not found.", 404);
  if (body.operation === "invite") await sendSetupLink(row);
  else if (["promote","demote"].includes(body.operation)) {
    const changed = await write(`${employees}?${eq("id", row.id)}&active=eq.true`, "PATCH", {is_shift_leader:body.operation === "promote"});
    if (!changed?.length) throw db.fail("Choose an active cleaner.");
  } else if (body.operation === "deactivate") {
    await write(`${employees}?${eq("id", row.id)}`, "PATCH",
      { active: false, setup_hash: null, setup_expires_at: null, ...clearSessions });
  } else throw db.fail("Invalid employee action.", 400);
  return json(response, 200, { ok: true });
}

module.exports = { staffDesk, adminStaffDesk, requireUnstaffed, dialBooking };
