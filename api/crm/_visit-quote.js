const crypto = require("node:crypto");
const db = require("../booking/_additional-store");
const { json, readJsonBody, getBooking } = require("../booking/_shared");
const { cleanerSections } = require("../booking/_cleaner-pdf");
const { money } = require("../booking/_added-services-model");
const pricing = require("./_visit-pricing");
const billing = require("./_visit-billing");
const table = "staff_visit_quotes";
const unavailable = () => db.fail("This quote is no longer available. Please contact IMAN.", 404);
const open = booking => booking && !booking.deletedAt && !booking.deleted_at &&
  !/^(completed|deleted|cancell?ed)$/i.test(booking.status);
const columns = "booking_id,version,status,employee_id,snapshot,priorities,expires_at,decided_at,delivery,order_id,payment_failed,invoice_status";
const repository = {
  async find(key, value) {
    return (await db.request(table + "?" + key + "=eq." + encodeURIComponent(value) + "&select=" + columns))[0];
  },
  async write(args) {
    const result = await db.rpc("staff_visit_quote_transition", args);
    return Array.isArray(result) ? result[0] : result;
  },
  async invoice(id, status) {
    await db.request(table + "?booking_id=eq." + encodeURIComponent(id) + "&invoice_status=eq.preparing",
      {method:"PATCH", body:JSON.stringify({invoice_status:status})});
  },
  async delivered(id, status) {
    await db.request(table + "?booking_id=eq." + encodeURIComponent(id) + "&delivery=eq.sending",
      {method:"PATCH", body:JSON.stringify({delivery:status})});
  }
};

function transition(booking, version, operation, data) {
  const {schedule, service, estimate, phone, email, client_name, address} = booking;
  return {p_booking:booking.id, p_expected:{schedule, service, estimate, phone, email, client_name, address},
    p_version:version, p_operation:operation, p_data:data};
}

function message(comparison, link, plan) {
  const describe = item => money(item.total) + " for " + Math.floor(item.minutes / 60) + "h " + (item.minutes % 60) + "m";
  return "IMAN Cleaning: Our team checked your booking. Original " + describe(comparison.original) +
    ". Suggested " + describe(comparison.revised) + ". Review the changes and choose within 2 hours: " +
    link + (plan === "hold" ? " Approval places a temporary hold of " +
      money(comparison.revised.total - comparison.original.total) + " on your saved card, collected at completion." : "") +
      " Without your approval, the original time and price stay in place.";
}

// A random, single-proposal capability travels in the URL fragment. Only its
// digest is stored, and an automatic link preview can never make a decision.
async function notify(booking, comparison, token, plan) {
  const body = message(comparison, "https://www.imancleaningservice.com/visit-quote.html#" + token, plan);
  try {
    const sms = await require("../booking/_notifications").sendCustomerSms(booking.phone, body);
    if (sms.status === "sent") return "sms";
  } catch { /* Try the booking email if the text provider was unavailable. */ }
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(booking.email || "")) return "failed";
  try {
    const { gmail } = require("../quote/_shared").getGoogleClients();
    const raw = Buffer.from(["To: " + booking.email, "Subject: Review your IMAN cleaning quote",
      "Content-Type: text/plain; charset=UTF-8", "", body].join("\r\n")).toString("base64url");
    await gmail.users.messages.send({ userId:"me", requestBody:{raw} });
    return "email";
  } catch { return "failed"; }
}

function statusFor(row) {
  return row.status === "pending" && Date.parse(row.expires_at) <= Date.now() ? "expired" : row.status;
}
function detail(row) {
  return { status:statusFor(row), comparison:row.snapshot.comparison, priorities:row.priorities,
    delivery:row.delivery, expiresAt:row.expires_at, decidedAt:row.decided_at };
}
// Keep item prices, taxes, discounts and payment details out of the review link.
function customerComparison({ original, revised, grease, changes }) {
  const choice = ({ total, minutes }) => ({ total, minutes });
  // Instant Quote includes individual prices in some moving-kitchen options.
  const answer = value => value.replace(/(?: — |, |\s*\(\+)\$\d+(?:\.\d{2})?\)?$/, "");
  return { original:choice(original), revised:choice(revised), grease,
    changes:changes.map(({label, before, after}) => ({label, before:answer(before), after:answer(after)})) };
}
function create({store = repository, send = notify, lookup = getBooking, stripe, deliver, syncCalendar} = {}) {
  async function finish(row) {
    // Only the winner of the database transition can dispatch this invoice.
    // Provider or delivery failures must never re-run an approved payment.
    let invoice = "failed";
    try {
      const fresh = await lookup(row.booking_id);
      if (open(fresh) && pricing.fingerprint(fresh) === row.version) {
        invoice = await billing.sendInvoice(fresh, row, deliver);
        if (syncCalendar) await syncCalendar(fresh);
        else await require("../booking/_shared").updateBookingGoogleCalendar(fresh, "reschedule", {notifyCustomer:false});
      }
    } catch { /* Surface the delivery state to the office separately. */ }
    await store.invoice(row.booking_id,invoice).catch(() => {});
    return {...row,invoice_status:invoice};
  }
  async function resolve(booking, row) {
    try {
      const result = await billing.checkHold(booking, row, stripe);
      const saved = await store.write(transition(booking, row.version, result.operation, result));
      return saved.status === "approved" ? finish(saved) : saved;
    } catch {
      // Unknown Stripe outcome or a lost DB response. Recover using the exact
      // same reserved ID. Never unlock Keep or allocate another authorization.
      return await store.find("booking_id", row.booking_id) || row;
    }
  }
  async function resume(booking, order) {
    const row = await store.find("booking_id", booking.id);
    if (!row || row.order_id !== order.id || row.status !== "processing") throw db.fail("Refresh the visit quote.");
    const result = await resolve(booking, row);
    if (result.status === "processing") throw db.fail("Authorization still unconfirmed. Check Stripe before retrying this operation.");
    return {order:(await lookup(booking.id)).estimate.addedServices.find(o => o.id === order.id)};
  }
  async function staff(context, body, verify) {
    const { booking, employeeId, session, web } = context;
    if (context.visit !== "1" || !open(booking)) throw unavailable();
    const current = await store.find("booking_id", booking.id);
    await verify();
    if (current && current.version !== pricing.fingerprint(booking)) {
      throw db.fail("The booking changed after the last check. Please contact the office.");
    }
    const sections = () => cleanerSections(current?.status === "approved" ? pricing.effective(booking, current) : booking).filter(s =>
      /^(Customer information|Eligibility and prescreening answers|Selected priorities|Customer notes)/i.test(s.title));
    if (current) return { ...detail(current), seed:current.snapshot.seed, edits:current.snapshot.edits, sections:sections() };
    const action = body?.action || "view";
    if (!["view","calculate","confirm"].includes(action)) throw db.fail("Unknown action.", 400);
    const result = pricing.prepare(booking, action === "view" ? {} : body.edits);
    if (action === "view") return {status:"draft", seed:result.seed, version:result.version, comparison:result.comparison,
      digest:result.digest, sections:sections()};
    if (body.version !== result.version) throw db.fail("The booking changed. Refresh before continuing.");
    if (action === "calculate") return {status:"draft", digest:result.digest, comparison:result.comparison};
    if (body.digest !== result.digest) throw db.fail("Review the latest changes before sending.");
    const pending = result.comparison.changes.length > 0;
    const token = pending ? crypto.randomBytes(32).toString("base64url") : null;
    const row = await store.write(transition(booking, result.version, pending ? "pending" : "matched",
      {employee:employeeId, session, web, snapshot:result.snapshot, tokenHash:token && pricing.hash(token)}));
    if (pending) {
      row.delivery = await send(booking, result.comparison, token, billing.plan(booking, row));
      await store.delivered(booking.id, row.delivery);
    }
    return { ...detail(row), edits:result.snapshot.edits, sections:sections() };
  }
  async function customer(body) {
    if (!/^[\w-]{43}$/.test(body?.token || "") || typeof body.token !== "string") throw unavailable();
    const tokenHash = pricing.hash(body.token);
    let row = await store.find("token_hash", tokenHash);
    if (!row) throw unavailable();
    const booking = await lookup(row.booking_id);
    if (!open(booking) || pricing.fingerprint(booking) !== row.version) throw unavailable();
    if (body.action === "check" && row.status === "processing") {
      row = await resolve(booking, row);
    } else if (!["view","check"].includes(body.action)) {
      if (!["approved","kept"].includes(body.action) || statusFor(row) !== "pending") throw db.fail("This request has already been answered or expired.");
      if (body.action === "approved" && row.snapshot.comparison.grease && body.grease !== true) {
        throw db.fail("Review the grease removal notice before approving.", 400);
      }
      const priorities = typeof body.priorities === "string" ? body.priorities.trim() : "";
      if (priorities.length > 600) throw db.fail("Limit priorities to 600 characters.", 400);
      const decision = {tokenHash, priorities, grease:body.grease === true};
      if (body.action === "kept") {
        row = await store.write(transition(booking, row.version, "kept", decision));
      } else {
        const plan = billing.plan(booking, row);
        if (["office","declined"].includes(plan)) throw db.fail("Contact IMAN before changing this booking.");
        if (plan === "hold") {
          if (body.authorizeHold !== true) throw db.fail("Refresh and review the temporary card hold before approving.",400);
          const order = billing.orderFor(booking, row);
          row = await store.write(transition(booking, row.version, "reserve", {...decision, order}));
          row = await resolve(await lookup(booking.id), row);
        } else {
          row = await finish(await store.write(transition(booking, row.version, "approved",
            {...decision, ...billing.reprice(booking,row)})));
        }
      }
    }
    const {status, comparison, priorities, expiresAt} = detail(row);
    const plan = status === "pending" ? billing.plan(booking, row) :
      status === "approved" ? (row.order_id ? "hold" : comparison.revised.total < comparison.original.total ? "reduce" : "same") : null;
    return {status, comparison:customerComparison(comparison), priorities, expiresAt, service:booking.service_label,
      plan, invoiceSent:row.invoice_status === "sent"};
  }
  return { staff, customer, resume };
}

const service = create();
async function cleaner(req, res, context, verify) {
  const body = req.method === "POST" ? await readJsonBody(req) : null;
  return json(res, 200, await service.staff(context, body, verify));
}
async function customer(req, res) {
  try {
    if (req.method !== "POST") return json(res, 405, {error:"Method not allowed."});
    return json(res, 200, await service.customer(await readJsonBody(req, 4096)));
  } catch (error) {
    return json(res, error.statusCode || 500, {error:error.statusCode && error.statusCode < 500 ? error.message : "Unable to open this quote."});
  }
}
async function admin(id) {
  const row = await repository.find("booking_id", id);
  if (!row) return {status:"unchecked"};
  const booking = await getBooking(id);
  const order = booking?.estimate?.addedServices?.find(o => o.id === row.order_id);
  return {...detail(row), employeeId:row.employee_id, invoice:row.invoice_status,
    billing:row.payment_failed ? "declined" : order?.status, outdated:!booking || pricing.fingerprint(booking) !== row.version};
}

async function applied(bookings) {
  const ids = bookings.filter(pricing.eligible).map(b => b.id).filter(id => /^[\w-]{1,100}$/.test(id));
  if (!ids.length) return bookings;
  const rows = [];
  for (let i = 0; i < ids.length; i += 25) {
    rows.push(...await db.request(table + "?booking_id=in.(" + ids.slice(i,i+25).join(",") +
      ")&status=in.(approved,kept)&select=booking_id,status,version,priorities,snapshot"));
  }
  return bookings.map(b => pricing.effective(b, rows.find(row => row.booking_id === b.id)));
}
module.exports = { create, cleaner, customer, admin, applied, message, resume:service.resume };
