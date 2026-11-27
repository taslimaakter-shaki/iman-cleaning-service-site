const crypto = require("node:crypto");
const { promisify } = require("node:util");
const db = require("../booking/_additional-store");
const { getBooking, json, readJsonBody } = require("../booking/_shared");
const { load: loadQuote } = require("./_quote-admin");
const { hydrate: hydrateWalkthrough } = require("./_walkthroughs");
const { validEmail, requestAddress } = require("../account/_shared");

const scrypt = promisify(crypto.scrypt);
const employees = "staff_desk_employees";
const assignments = "staff_desk_assignments";
const origin = "https://www.imancleaningservice.com";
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

function publicEmployee(row) {
  return { id: row.id, name: row.name, email: row.email, active: row.active, hasPassword: Boolean(row.password_hash) };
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
    "If you did not expect this message, contact IMAN Cleaning Service."
  ].join("\r\n");
  await gmail.users.messages.send({ userId: "me", requestBody: { raw: Buffer.from(message).toString("base64url") } });
}

function sessionFilter(request) {
  const bearer = /^Bearer (.+)$/.exec(request.headers?.authorization || "")?.[1];
  if (!validToken(bearer)) throw denied();
  return `${eq("session_hash", hash(bearer))}&active=eq.true&session_expires_at=gt.${encodeURIComponent(new Date().toISOString())}`;
}

function bookingView(row) {
  const { arrivalPreference, secondVisitSchedule, orderNumber } = row.estimate || {};
  return {
    id: row.id, orderNumber, clientName: row.client_name, service: row.service, serviceLabel: row.service_label,
    status: row.status, schedule: row.schedule, address: row.address, notes: row.notes,
    estimate: { arrivalPreference: arrivalPreference && {
      windowLabel: arrivalPreference.windowLabel, flexible: arrivalPreference.flexible,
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
  return { id: row.id, businessName: row.businessName, customerName: row.customerName, address: row.address,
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

async function staffDesk(request, response) {
  response.setHeader("Cache-Control", "no-store");
  try {
    const operation = request.query?.operation;
    if (request.method === "GET" && operation === "tasks") {
      const filter = sessionFilter(request);
      const row = await first(`${employees}?${filter}&select=id`);
      if (!row) throw denied();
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
      const [current, currentAssignments] = await Promise.all([first(`${employees}?${filter}&select=id`), assignedRows(row.id)]);
      if (!current) throw denied();
      const currentBookings = new Set(currentAssignments.filter(task => task.kind === "booking").map(task => task.task_id));
      const currentQuotes = new Set(currentAssignments.filter(task => task.kind === "walkthrough").map(task => task.task_id));
      return json(response, 200, { employeeId: row.id,
        bookings: bookings.filter(item => item && item.status !== "Cancelled" && currentBookings.has(item.id)).map(bookingView),
        quotes: quotes.filter(item => item?.walkthrough && !item.deletedAt && item.status !== "Deleted" && quoteIds.has(item.id) && currentQuotes.has(item.id)).map(walkthroughView) });
    }
    if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
    if (operation === "logout") {
      await write(`${employees}?${sessionFilter(request)}`, "PATCH", { session_hash: null, session_expires_at: null });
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
        { password_hash, setup_hash: null, setup_expires_at: null, session_hash: null, session_expires_at: null });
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
    const updated = await write(`${employees}?${eq("id", id)}&active=eq.true&${eq("password_hash", row.password_hash)}`,
      "PATCH", { session_hash: hash(session), session_expires_at: expiry(168) });
    if (!updated?.length) throw denied();
    return json(response, 200, { token: session, employeeId: id });
  } catch (error) {
    const code = error.statusCode || 500;
    return json(response, code, { error: code >= 500 && code !== 503 ? "Staff Desk is temporarily unavailable." : error.message });
  }
}

async function adminStaffDesk(request, response) {
  response.setHeader("Cache-Control", "no-store");
  if (request.method === "GET") {
    const rows = await db.request(`${employees}?order=name.asc,id.asc`);
    const taskId = request.query?.taskId;
    const kind = request.query?.kind;
    const assignment = taskId && ["booking", "walkthrough"].includes(kind)
      ? await first(`${assignments}?${eq("kind", kind)}&${eq("task_id", taskId)}`) : null;
    return json(response, 200, { employees: rows.map(publicEmployee), employeeIds: assignment?.employee_ids || [] });
  }
  if (request.method !== "POST") return json(response, 405, { error: "Method not allowed." });
  const body = await readJsonBody(request, 8192);
  if (body.operation === "assign") {
    const { kind, taskId } = body;
    if (!["booking", "walkthrough"].includes(kind) || typeof taskId !== "string" || !/^[\w-]{1,100}$/.test(taskId) || !Array.isArray(body.employeeIds)) {
      throw db.fail("Invalid assignment.", 400);
    }
    const ids = [...new Set(body.employeeIds)];
    if (ids.length > 20 || ids.some(id => !validEmployeeId(id))) throw db.fail("Invalid employee IDs.", 400);
    const rows = await Promise.all(ids.map(account));
    if (rows.some(row => !row?.active)) throw db.fail("Choose active employees.", 400);
    const task = kind === "booking" ? await getBooking(taskId) :
      await getWalkthrough(taskId);
    if (!task || task.deletedAt || ["Cancelled", "Deleted"].includes(task.status)) throw db.fail("This task is unavailable.", 404);
    await write(assignments, "POST", { kind, task_id: taskId, employee_ids: ids }, "resolution=merge-duplicates,return=representation");
    return json(response, 200, { ok: true });
  }
  if (body.operation === "create") {
    const name = String(body.name || "").trim();
    const email = validEmail(body.email);
    if (!name || name.length > 120 || !email || /[<>,;\r\n]/.test(email)) throw db.fail("Enter a name and a valid invitation email.", 400);
    try {
      const [row] = await write(employees, "POST", { name, email });
      return json(response, 200, { employee: publicEmployee(row) });
    } catch (error) {
      if (error.statusCode === 409) throw db.fail("An employee with that email already exists.", 409);
      throw error;
    }
  }
  const row = await account(employeeId(body.employeeId));
  if (!row) throw db.fail("Employee not found.", 404);
  if (body.operation === "invite") await sendSetupLink(row);
  else if (body.operation === "deactivate") {
    await write(`${employees}?${eq("id", row.id)}`, "PATCH",
      { active: false, setup_hash: null, setup_expires_at: null, session_hash: null, session_expires_at: null });
  } else throw db.fail("Invalid employee action.", 400);
  return json(response, 200, { ok: true });
}

module.exports = { staffDesk, adminStaffDesk };
