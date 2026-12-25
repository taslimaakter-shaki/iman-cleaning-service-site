const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Readable } = require("node:stream");
const crypto = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");

// Exercise the real handlers and migration with an in-memory Postgres database.
// This adapter only implements the small set of PostgREST queries used by Staff Desk.
async function fixture() {
  const pg = new PGlite();
  const sql = fs.readFileSync(require.resolve("../supabase/migrations/20261225000000_staff_desk_accounts.sql"), "utf8");
  await pg.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  await pg.exec(sql);
  await pg.exec(sql);
  const numbering = fs.readFileSync(require.resolve("../supabase/migrations/20261225010000_sequential_staff_ids.sql"), "utf8");
  // Rehearse an upgrade from one legacy ID and one manually selected ID.
  await pg.exec(`
    insert into staff_desk_employees (name,email) values ('First','first@example.test');
    insert into staff_desk_employees (id,name,email,active) values ('IMAN-000002','Second','second@example.test',false);
  `);
  await pg.exec(numbering);
  await pg.exec(numbering);
  await pg.exec("set role service_role");
  const upgraded = await pg.query("insert into staff_desk_employees(name,email) values('Third','third@example.test') returning id");
  assert.equal(upgraded.rows[0].id, "IMAN-000003");
  assert.deepEqual((await pg.query("select id from staff_desk_employees order by id")).rows.map(row=>row.id),
    ["IMAN-000001","IMAN-000002","IMAN-000003"]);
  // Start the API tests with an empty in-memory roster.
  await pg.exec("delete from staff_desk_employees; update staff_desk_employee_counter set last_number=0");
  const store = require("../api/booking/_additional-store");
  const shared = require("../api/booking/_shared");
  const messages = [];
  const visits = [
    { id: "visit_1", client_name: "Example Park", service_label: "Moving Cleaning", schedule: "2030-04-12T14:00:00Z", status: "Confirmed", address: "1 Fictional Ave, Queens",
      notes:"Internal summary: $450 including tax", email:"example@example.test", phone:"555-555-0000",
      estimate: {orderNumber:"Private order", payment:{paidCents:1000}, teamHours:2.5, manHours:10, cleanerCount:2, calendarReservationHours:3.5, secondVisitSchedule:"2030-04-13T14:00:00Z"} },
    { id: "visit_2", client_name: "Example Lane", service_label: "Recurring Cleaning", schedule: "2030-04-13T16:00:00Z", status: "Confirmed" },
    { id: "visit_3", status: "Cancelled" }
  ];
  const walk = { id: "walk_1", businessName: "Sample Gallery", email: "hidden@example.test", status: "Requested",
    walkthrough: { preferredDate:"2030-04-11", preferredTime:"10:00", fields: { secret: true } } };
  shared.getBooking = async id => visits.find(item => item.id === id);
  require("../api/crm/_quote-admin").load = async (_, id) => ({ record: { id, formFields: { "Request Type":"Commercial walkthrough" } } });
  require("../api/crm/_walkthroughs").hydrate = async (_, record) => record.id === walk.id ? walk : null;
  require("../api/quote/_shared").getGoogleClients = () => ({
    gmail:{ users:{ messages:{ send: async ({ requestBody }) => messages.push(Buffer.from(requestBody.raw,"base64url").toString()) } } },
    config:{ emailFrom:"sample@example.test" }
  });
  global.fetch = async url => {
    assert.match(url, /^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/);
    return { ok:true, text:async () => "" };
  };
  store.request = async (path, options={}) => {
    const [table,qs] = path.split("?");
    assert.ok(["staff_desk_employees","staff_desk_assignments"].includes(table));
    const params = new URLSearchParams(qs);
    const args = [];
    const bind = value => "$" + args.push(value);
    const data = JSON.parse(options.body || "{}");
    const fields = Object.keys(data);
    let query;
    if (options.method === "POST") {
      query = "insert into " + table + "(" + fields.join() + ") values(" + Object.values(data).map(bind).join() + ") returning *";
    } else {
      query = options.method === "PATCH" ? "update " + table + " set " + fields.map(k => k + "=" + bind(data[k])).join() :
        "select " + (params.get("select") || "*") + " from " + table;
      const where = [];
      for (const [key,value] of params) {
        if (["select","order","offset","limit"].includes(key)) continue;
        const op = {eq:"=",gt:">",cs:"@>"}[value.slice(0,2)];
        assert.ok(op);
        where.push(key + op + bind(value.slice(3)));
      }
      if (where.length) query += " where " + where.join(" and ");
      if (params.get("order") === "id.asc") query += " order by id asc";
      if (params.get("order") === "name.asc,id.asc") query += " order by name asc,id asc";
      if (options.method === "PATCH") query += " returning *";
    }
    try { return (await pg.query(query, args)).rows; }
    catch (error) {
      if (error.code === "23505") throw store.fail("Duplicate");
      if (error.code === "P0001") throw store.fail(error.message);
      throw error;
    }
  };
  store.rpc = async (name, args) => {
    assert.ok(["save_staff_desk_assignment","consume_staff_desk_limit"].includes(name));
    const keys = Object.keys(args).map((key,i) => key + " => $" + (i+1)).join();
    try { return (await pg.query("select " + name + "(" + keys + ") as result",Object.values(args))).rows[0].result; }
    catch (error) { if (error.code === "P0001") throw store.fail(error.message); throw error; }
  };
  process.env.ADMIN_TOKEN = "local-admin-only";
  const handler = require("../api/crm/[action]");
  async function call(action, query, body, headers={}) {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method: body ? "POST" : "GET", headers: { host:"desk.test", ...headers }, query: { ...query, action }
    });
    const res = { headers:{}, setHeader(k,v) { this.headers[k.toLowerCase()] = v; },
      end(text) { this.body = this.headers["content-type"] === "application/pdf" ? text : JSON.parse(text); } };
    await handler(req,res);
    if (action === "staff-desk" || res.statusCode === 200) assert.equal(res.headers["cache-control"], "no-store");
    return { status:res.statusCode, headers:res.headers, body:res.body };
  }
  const admin = (body, query={}) => call("employees",query,body,{"x-admin-token":"local-admin-only"});
  const desk = (operation,body,headers,query={}) => call("staff-desk",{operation,...query},body,headers);
  async function create(name,role) {
    const result = await admin({operation:"create", name, email:name+"@example.test", role});
    assert.equal(result.status,200, JSON.stringify(result.body));
    assert.equal(result.body.employee.role,"employee");
    return result.body.employee.id;
  }
  const latestLink = () => messages.at(-1).match(/\.html#([\w-]{43})/)[1];
  async function setup(employeeId,password) {
    assert.equal((await admin({operation:"invite",employeeId})).status,200);
    const token = latestLink();
    assert.ok(messages.at(-1).includes(employeeId));
    assert.equal((await desk("setup",{token,password})).status,200);
    return token;
  }
  return { pg, call, create, admin, desk, setup, latestLink, messages, store };
}

async function run() {
  const { pg, call, admin, desk, create, setup, store, latestLink } = await fixture();
  try {
    const legacy = await create("Morgan"), worker = await create("Drew"), other = await create("Sam","employee");
    assert.deepEqual([legacy,worker,other], ["IMAN-000001","IMAN-000002","IMAN-000003"]);
    // A previously elevated account still signs in as a cleaner only.
    await pg.query("update staff_desk_employees set role='manager' where id=$1",[legacy]);
    const candidate = { operation:"create",name:"Taylor",email:"taylor@example.test" };
    assert.equal((await admin({...candidate,role:"manager"})).status,400);
    assert.equal((await admin({operation:"role",employeeId:worker,role:"manager"})).status,400);
    assert.equal((await admin({...candidate,role:"admin"})).status,400);
    const duplicateEmail = await admin({...candidate,email:"SAM@example.test"});
    assert.equal(duplicateEmail.status,409);
    assert.match(duplicateEmail.body.error,/email already exists/);
    const roster = (await admin()).body.employees;
    assert.ok(roster.every(row => row.role === "employee"));
    assert.deepEqual(roster.map(row => row.id), [legacy,worker,other]);
    // Stale CRM forms cannot override the next number, and rejected attempts leave no gaps.
    const automatic = await admin({...candidate,employeeId:"123456"});
    assert.equal(automatic.body.employee.id,"IMAN-000004");
    const pair = await Promise.all([create("Chris"),create("Blair")]);
    assert.deepEqual(pair.sort(),["IMAN-000005","IMAN-000006"]);
    assert.equal((await admin({operation:"deactivate",employeeId:pair[1]})).status,200);
    assert.equal(await create("Avery"),"IMAN-000007");
    const password = crypto.randomUUID();
    const first = await setup(legacy,password);
    await setup(worker,password + " ");
    assert.equal((await desk("setup",{token:first,password})).status,400);
    assert.equal((await desk("login",{employeeId:worker,password})).status,401);
    const signin = async (employeeId,pw) => {
      const {body,status} = await desk("login",{ employeeId,password:pw,role:"manager" });
      assert.equal(status,200);
      assert.equal(body.role,"employee");
      return { authorization:"Bearer " + body.token };
    };
    const native = await signin(legacy,password);
    const cleaner = await signin(worker,password + " ");
    assert.equal((await call("employees",{},null,native)).status,401);
    assert.equal((await call("employees",{},{operation:"role",role:"manager",employeeId:worker},cleaner)).status,401);
    const webHeaders = { "x-staff-desk":"web", origin:"https://desk.test" };
    const result = await desk("login",{employeeId:legacy.toLowerCase(),password},webHeaders);
    assert.equal(result.status,200);
    assert.equal(result.body.token,undefined);
    assert.equal(result.body.role,"employee");
    assert.match(result.headers["set-cookie"], /Secure; HttpOnly; SameSite=Strict/);
    const web = { ...webHeaders, cookie:result.headers["set-cookie"].split(";")[0], "x-employee-id":legacy };
    const tasks = headers => desk("tasks",null,headers);
    assert.equal((await tasks({...web,"x-employee-id":worker})).status,401);
    assert.equal((await tasks({...web,origin:"https://different.test"})).status,403);
    const job = { kind:"booking", taskId:"visit_1" }, walk = { kind:"walkthrough", taskId:"walk_1" };
    const pdf = (session, taskId = job.taskId, visit = "1") => desk("visit-pdf",null,session,{taskId,visit});
    assert.equal((await pdf({})).status,401);
    assert.equal((await pdf(web)).status,404);
    for (const session of [web,native,cleaner]) {
      const empty = await tasks(session);
      assert.equal(empty.status,200);
      assert.deepEqual(empty.body.bookings,[]);
      assert.deepEqual(empty.body.quotes,[]);
      assert.equal(empty.body.role,"employee");
      assert.equal((await desk("assignment",null,session,job)).status,403);
      assert.equal((await desk("assign",{...job,employeeIds:[worker]},session)).status,403);
    }
    assert.equal((await admin({operation:"assign",...job,employeeIds:["IMAN-999999"]})).status,409);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[worker,legacy]})).status,200);
    assert.equal((await admin({operation:"assign",kind:"booking",taskId:"visit_2",employeeIds:[other]})).status,200);
    assert.equal((await admin({operation:"assign",...walk,employeeIds:[worker]})).status,200);
    const team = (await admin(null, job)).body;
    assert.deepEqual(team.employeeIds,[worker,legacy]);
    for (const session of [web,native]) {
      const limited = (await tasks(session)).body;
      assert.deepEqual(limited.bookings.map(x=>x.id),[job.taskId]);
      assert.equal(limited.bookings[0].durationMinutes,150);
      assert.deepEqual(limited.quotes,[]);
    }
    const own = (await tasks(cleaner)).body;
    assert.deepEqual(own.bookings.map(x=>x.id),[job.taskId]);
    assert.deepEqual(own.quotes.map(x=>x.id),[walk.taskId]);
    assert.equal(own.bookings[0].estimate.payment,undefined);
    assert.equal(own.bookings[0].durationMinutes,150);
    assert.equal(own.bookings[0].estimate.secondVisitSchedule,"2030-04-13T14:00:00Z");
    assert.equal(own.bookings[0].estimate.manHours,undefined);
    const original = await require("../api/booking/_shared").getBooking("visit_1");
    for (const key of ["status","orderNumber","notes","email","phone"]) assert.ok(!(key in own.bookings[0]));
    for (const session of [web,native,cleaner]) {
      const copy = await pdf(session,job.taskId,"2");
      assert.equal(copy.status,200);
      assert.equal(copy.headers["content-type"],"application/pdf");
      assert.match(copy.headers["content-disposition"],/^inline; filename="IMAN-Cleaning-Visit\.pdf"$/);
      assert.equal(copy.body.subarray(0,5).toString(),"%PDF-");
      assert.equal((await pdf(session,"visit_2")).status,404);
    }
    assert.equal((await pdf(cleaner,walk.taskId)).status,404);
    assert.equal((await pdf(web,"bad&id=1")).status,400);
    assert.equal((await pdf(web,job.taskId,"3")).status,400);
    assert.equal((await pdf({...web,"x-employee-id":worker})).status,401);
    original.status = "Cancelled";
    assert.equal((await pdf(web)).status,404);
    original.status = "Confirmed";
    original.deletedAt = new Date().toISOString();
    assert.equal((await pdf(web)).status,404);
    delete original.deletedAt;
    // Revoke between the initial assignment check and delivery.
    const builder = require("../api/booking/_cleaner-pdf");
    const build = builder.buildCleanerPdf;
    builder.buildCleanerPdf = async (...args) => {
      const data = await build(...args);
      await admin({operation:"assign",...job,employeeIds:[worker]});
      return data;
    };
    try { assert.equal((await pdf(web)).status,404); }
    finally { builder.buildCleanerPdf = build; }
    assert.equal((await pdf(native)).status,404);
    await admin({operation:"assign",...job,employeeIds:[worker,legacy]});
    const saved = original.estimate;
    for (const [estimate, expected] of [
      [{hours:"1.75"},105], [{laborHours:5,cleanerCount:2},150],
      [{manHours:12,cleanerCount:2,secondVisitSchedule:saved.secondVisitSchedule},180],
      [{calendarReservationHours:4},null], [{teamHours:"invalid"},null]
    ]) {
      original.estimate = estimate;
      if (!estimate.secondVisitSchedule) assert.equal((await pdf(web, job.taskId, "2")).status,404);
      assert.equal((await tasks(cleaner)).body.bookings[0].durationMinutes,expected);
    }
    original.estimate = saved;
    assert.equal(own.quotes[0].email,undefined);
    assert.equal(own.quotes[0].walkthrough.fields,undefined);
    assert.equal((await admin({operation:"assign",...walk,employeeIds:[]})).status,200);
    assert.deepEqual((await tasks(cleaner)).body.quotes,[]);
    assert.equal((await desk("logout",{},web)).status,200);
    assert.equal((await tasks(web)).status,401);
    assert.equal((await tasks(native)).status,200);
    const next = await desk("login",{employeeId:legacy,password},webHeaders);
    const secondWeb = { ...web, cookie:next.headers["set-cookie"].split(";")[0] };
    assert.equal((await tasks(secondWeb)).status,200);
    assert.equal((await admin({operation:"deactivate",employeeId:legacy})).status,200);
    assert.equal((await tasks(secondWeb)).status,401);
    assert.equal((await pdf(secondWeb)).status,401);
    assert.equal((await pdf(native)).status,401);
    assert.equal((await tasks(native)).status,401);
    assert.equal((await store.rpc("save_staff_desk_assignment", {p_kind:"booking",p_task_id:"visit_1",p_employee_ids:[],p_manager_session:"revoked"})),false);
    assert.equal((await desk("recover",{employeeId:worker})).status,200);
    assert.equal((await desk("setup",{token:latestLink(),password:"short"})).status,400);
    assert.equal((await desk("setup",{token:latestLink(),password:password+"new"})).status,200);
    assert.equal((await tasks(cleaner)).status,401);
    const fresh = await signin(worker,password+"new");
    await admin({operation:"deactivate",employeeId:worker});
    assert.equal((await tasks(fresh)).status,401);
    assert.equal((await desk("login",{employeeId:worker,password:password+"new"})).status,401);
    for(let n=0;n<4;n++) assert.equal((await desk("recover",{employeeId:"IMAN-987654"})).status,200);
    assert.equal((await desk("recover",{employeeId:"IMAN-987654"})).status,429);
    await pg.exec("update staff_desk_employee_counter set last_number=999999");
    const exhausted = await admin({...candidate,email:"last@example.test"});
    assert.equal(exhausted.status,409);
    assert.match(exhausted.body.error,/No employee IDs remaining/);
    console.log("Staff Desk sequential IDs, cleaner-only access, CRM assignments, login, independent sessions, revocation and migration passed.");
  } finally { await pg.close(); }
}
module.exports = fixture;
if (require.main === module) run().catch(error => { console.error(error.message, error.stack); process.exitCode=1; });
