const assert = require("node:assert/strict");
const fs = require("node:fs");
const { Readable } = require("node:stream");
const crypto = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");

// One synthetic canvas frame. Vary its duration to exercise the server-side clip limit.
async function mp4(seconds) {
  const {Output,Mp4OutputFormat,BufferTarget,EncodedVideoPacketSource,EncodedPacket}=require("mediabunny");
  const output=new Output({format:new Mp4OutputFormat(),target:new BufferTarget()});
  const video=new EncodedVideoPacketSource("avc");
  output.addVideoTrack(video);
  await output.start();
  const frame=Buffer.from("AAAAOwYFMkdWStxcTEM/lO/FETzRQ6gBAAADAAEDAAADAAECABt3QAsAAAMAAAMAAAMB9AwDiSsBDf////+AAAAAZSW4IAEfqIEtMheY7Bd6yK4NJsP3LL1xygyeL2dmyu/y8QOQ03n0A3lY8wuh2rp6ekotd4Kye/ZkV3TtO96QvzrgANaE5UVKdRnTFZUwAMYWAAEMPI62b5m3zeJcqTdbGG1kxNeA","base64");
  await video.add(new EncodedPacket(frame,"key",0,seconds),{decoderConfig:{
    codec:"avc1.640014",codedWidth:320,codedHeight:240,description:Buffer.from("AWQAFP/hAA4nZAAUrFaBQfpuAhoCBAEABCjuPLD9+PgA","base64")
  }});
  await output.finalize();
  return Buffer.from(output.target.buffer);
}

// Exercise the real handlers and migration with an in-memory Postgres database.
// This adapter only implements the small set of PostgREST queries used by Staff Desk.
async function fixture() {
  const pg = new PGlite();
  const sql = fs.readFileSync(require.resolve("../supabase/migrations/20261225000000_staff_desk_accounts.sql"), "utf8");
  await pg.exec("create role anon; create role authenticated; create role service_role bypassrls;");
  await pg.exec(sql);
  await pg.exec(sql);
  await pg.exec("alter table staff_desk_assignments alter column employee_ids drop default");
  const numbering = fs.readFileSync(require.resolve("../supabase/migrations/20261225010000_sequential_staff_ids.sql"), "utf8");
  // Rehearse an upgrade from one legacy ID and one manually selected ID.
  await pg.exec(`
    insert into staff_desk_employees (name,email) values ('First','first@example.test');
    insert into staff_desk_employees (id,name,email,active) values ('IMAN-000002','Second','second@example.test',false);
  `);
  await pg.exec(numbering);
  await pg.exec(numbering);
  await pg.exec(`
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table public.bookings(id text primary key, status text, estimate jsonb, schedule text, service text,
      client_name text, phone text, email text, address text);
    insert into public.bookings values ('visit_1','Confirmed','{"secondVisitSchedule":"2030-04-13T14:00:00Z"}'),('visit_2','Confirmed','{}');
    grant select,update on public.bookings to service_role;
  `);
  const workMigration = fs.readFileSync(require.resolve("../supabase/migrations/20261225020000_staff_visit_work.sql"), "utf8");
  await pg.exec(workMigration);
  await pg.exec(workMigration);
  const mediaSql = fs.readFileSync(require.resolve("../supabase/migrations/20261225030000_staff_visit_media.sql"), "utf8");
  await pg.exec(mediaSql);
  await pg.exec(mediaSql);
  for (const migration of ["20261225040000_staff_visit_quotes","20261225050000_staff_walkthrough_clock",
    "20261225060000_optional_staff_walkthrough","20261225070000_staff_final_walkthrough","20261225080000_staff_team_shift",
    "20261225090000_staff_assignment_text","20261225100000_staff_edit_work_note","20261225110000_staff_visit_approval_sms",
    "20261225120000_pending_walkthrough_clock","20261225130000_staff_completion_checklist"]) {
    const code = fs.readFileSync(require.resolve("../supabase/migrations/" + migration + ".sql"),"utf8");
    await pg.exec(code);
    await pg.exec(code);
  }
  assert.equal((await pg.query("select has_function_privilege('authenticated', 'staff_desk_walkthrough(text,integer,text,boolean,jsonb)', 'execute') as ok")).rows[0].ok,false);
  assert.equal((await pg.query("select has_function_privilege('authenticated', 'staff_desk_clock_out(text,integer,text,text,boolean,uuid,uuid,jsonb)', 'execute') as ok")).rows[0].ok,false);
  assert.equal((await pg.query("select public from storage.buckets where id='staff-visit-videos'")).rows[0].public,false);
  assert.equal((await pg.query("select public from storage.buckets where id='staff-visit-photos'")).rows[0].public,false);
  assert.equal((await pg.query("select has_table_privilege('authenticated', 'staff_desk_visit_work', 'select') as ok")).rows[0].ok,false);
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
  const visit = visits[0];
  await pg.query("update bookings set estimate=$1,schedule=$2,client_name=$3,phone=$4,email=$5,address=$6 where id='visit_1'",
    [visit.estimate,visit.schedule,visit.client_name,visit.phone,visit.email,visit.address]);
  require("../api/crm/_quote-admin").load = async (_, id) => ({ record: { id, formFields: { "Request Type":"Commercial walkthrough" } } });
  require("../api/crm/_walkthroughs").hydrate = async (_, record) => record.id === walk.id ? walk : null;
  require("../api/quote/_shared").getGoogleClients = () => ({
    gmail:{ users:{ messages:{ send: async ({ requestBody }) => messages.push(Buffer.from(requestBody.raw,"base64url").toString()) } } },
    config:{ emailFrom:"sample@example.test" }
  });
  const photos = new Map();
  process.env.SUPABASE_URL = "https://storage.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "local-test";
  global.fetch = async (url,options) => {
    const base = "https://storage.example.test/storage/v1";
    if (url.startsWith(base+"/object/")) {
      assert.equal(options.headers.Authorization, "Bearer local-test");
      if (url.includes("/upload/sign/")) return {ok:true,json:async()=>({url:url.slice(base.length)+"?token=upload"})};
      if (url.includes("/object/sign/")) {
        assert.equal(JSON.parse(options.body).expiresIn,180);
        return {ok:true,json:async()=>({signedURL:url.slice(base.length)+"?token=read"})};
      }
      if (options.method === "GET" && !photos.has(url)) return {ok:false};
      if (options.method === "POST") photos.set(url,options.body);
      if (options.method === "DELETE") photos.delete(url);
      return {ok:true,arrayBuffer:async () => photos.get(url)};
    }
    assert.match(url, /^https:\/\/api\.pwnedpasswords\.com\/range\/[0-9A-F]{5}$/);
    return { ok:true, text:async () => "" };
  };
  store.request = async (path, options={}) => {
    const [table,qs] = path.split("?");
    assert.ok(["staff_desk_employees","staff_desk_assignments","staff_desk_visit_work","staff_desk_shift_credits","staff_visit_quotes","staff_desk_plan_decisions"].includes(table));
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
        "select " + (params.get("select") === "*,staff_desk_employees(name)" ?
          "*,(select json_build_object('name',name) from staff_desk_employees where id=employee_id) as staff_desk_employees" :
          params.get("select") || "*") + " from " + table;
      const where = [];
      for (const [key,value] of params) {
        if (["select","order","offset","limit"].includes(key)) continue;
        if (key === "id" && value.startsWith("in.(")) {
          where.push("id=any(" + bind(value.slice(4,-1).split(",")) + "::text[])");
          continue;
        }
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
    assert.ok(["save_staff_desk_assignment","save_staff_desk_team","save_staff_desk_pair","staff_desk_edit_note","consume_staff_desk_limit","staff_desk_log_work","staff_desk_walkthrough","staff_desk_clock_out","staff_desk_save_completion"].includes(name));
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
      end(text) { this.body = ["application/pdf","image/jpeg"].includes(this.headers["content-type"]) ? text : JSON.parse(text); } };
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
  return { photos,pg, call, create, admin, desk, setup, latestLink, messages, store };
}

async function run() {
  const { photos, pg, call, admin, desk, create, setup, store, latestLink } = await fixture();
  try {
    const texts = [];
    const communication = require("../api/crm/_communications");
    let failText = false;
    communication.sendCustomerMessage = async (body,options) => {
      assert.equal(options.staffSms,true);
      await options.beforeSend();
      if (failText) throw Error("Simulated provider failure");
      texts.push(body);
      return {messageId:"fake"};
    };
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
    assert.equal((await desk("visit-contact",null,{},job)).status,401);
    assert.equal((await pdf({})).status,401);
    assert.equal((await pdf(web)).status,404);
    for (const session of [web,native,cleaner]) {
      assert.equal((await desk("visit-contact",null,session,job)).status,404);
      assert.equal((await desk("visit-quote",null,session,{taskId:job.taskId})).status,404);
      assert.equal((await desk("visit-quote",{action:"confirm"},session,{taskId:job.taskId})).status,404);
      assert.equal((await call("employees",{operation:"visit-quote",taskId:job.taskId},null,session)).status,401);
      const empty = await tasks(session);
      assert.equal(empty.status,200);
      assert.deepEqual(empty.body.bookings,[]);
      assert.deepEqual(empty.body.quotes,[]);
      assert.equal(empty.body.role,"employee");
      assert.equal((await desk("assignment",null,session,job)).status,403);
      assert.equal((await desk("assign",{...job,employeeIds:[worker]},session)).status,403);
    }
    assert.equal((await call("employees",{},{operation:"promote",employeeId:worker},cleaner)).status,401);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[worker],leaderId:worker})).status,409);
    for (const employeeId of [legacy,other]) assert.equal((await admin({operation:"promote",employeeId})).status,200);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[worker],leaderId:legacy})).status,400);
    assert.equal((await admin({operation:"assign",...job,employeeIds:["IMAN-999999"]})).status,409);
    const teamSave = {operation:"assign",...job,employeeIds:[worker,legacy],leaderId:legacy};
    assert.equal((await admin({...teamSave,employeeIds:[legacy]})).status,200);
    assert.equal(texts.length,0);
    const pairResults = await Promise.all([admin(teamSave),admin({...teamSave,employeeIds:[legacy,worker]})]);
    assert.deepEqual(pairResults.map(result=>result.body.customerNotification.status).sort(),["sent","unchanged"]);
    assert.equal(texts.length,1);
    assert.equal(texts[0].phone,"555-555-0000");
    assert.match(texts[0].message,/assigned cleaning professionals are Drew and Morgan/);
    assert.doesNotMatch(texts[0].message,/leader|manager|cleaner|IMAN-000|@/i);
    assert.equal((await admin(teamSave)).status,200);
    const teamData = (await admin(null,{operation:"team",taskId:job.taskId})).body;
    assert.deepEqual(teamData.names,["Drew","Morgan"]);
    assert.equal(teamData.noticeStatus,"sent");
    assert.equal((await admin({operation:"assign",kind:"booking",taskId:"visit_2",employeeIds:[other],leaderId:other})).status,200);
    assert.equal((await admin({operation:"assign",...walk,employeeIds:[worker]})).status,200);
    assert.equal(texts.length,1,"single and walkthrough assignments must be silent");
    const team = (await admin(null, job)).body;
    assert.deepEqual(team.employeeIds,[worker,legacy]);
    assert.equal(team.leaderId,legacy);
    assert.equal(team.employees.find(e=>e.id===legacy).isShiftLeader,true);
    assert.equal((await tasks(cleaner)).body.isShiftLeader,false);
    assert.equal((await tasks(native)).body.isShiftLeader,true);
    assert.equal((await desk("visit-quote",null,cleaner,job)).status,403);
    assert.equal((await desk("plan-decisions",null,{})).status,401);
    await pg.exec("begin");
    await pg.query("insert into staff_visit_quotes (booking_id,version,employee_id,snapshot,status,decided_at) values ('visit_1','example','IMAN-000001','{}','kept',now())");
    for (const session of [web,native]) {
      const result = (await desk("plan-decisions",null,session)).body;
      assert.equal(result.decisions[0].taskId,"visit_1");
      assert.equal(result.decisions[0].status,"kept");
      assert.deepEqual(Object.keys(result.decisions[0]).sort(),["decidedAt","status","taskId"]);
    }
    assert.deepEqual((await desk("plan-decisions",null,cleaner)).body.decisions,[]);
    await pg.exec("rollback");
    assert.equal((await desk("visit-quote",{action:"confirm"},cleaner,job)).status,403);
    for (const body of [null,{action:"history"},{action:"call"},{action:"text",message:"test"}]) {
      assert.equal((await desk("visit-contact",body,cleaner,job)).status,403);
    }
    const sha = string => crypto.createHash("sha256").update(string).digest("hex");
    const dial = { source_id:job.taskId, visit:"1", employee_id:legacy, web:true,
      session_binding:sha(sha(web.cookie.split("=")[1])) };
    const {dialBooking} = require("../api/crm/_staff-desk");
    assert.equal((await dialBooking(dial)).id,job.taskId);
    await assert.rejects(dialBooking({...dial,session_binding:"stale"}),{statusCode:401});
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
    const renderer = require("../api/booking/_cleaner-pdf");
    const renderPdf = renderer.buildCleanerPdf;
    const policies = [];
    renderer.buildCleanerPdf = async (...args) => {
      policies.push(args[2].includeContact);
      return renderPdf(...args);
    };
    try {
      await pdf(cleaner);
      await pdf(web);
      assert.deepEqual(policies,[false,true]);
    } finally { renderer.buildCleanerPdf = renderPdf; }
    assert.equal((await pdf(cleaner,walk.taskId)).status,404);
    assert.equal((await pdf(web,"bad&id=1")).status,400);
    assert.equal((await pdf(web,job.taskId,"3")).status,400);
    assert.equal((await pdf({...web,"x-employee-id":worker})).status,401);
    // Two employees work on the same visit. A web/native login pair represents one employee.
    const work = (session,body=null,visit="1",taskId=job.taskId) => desk("visit-work",body,session,{taskId,visit});
    const act = async (session,action,lastClock,extra={}) => {
      const response = await work(session,{id:crypto.randomUUID(),action,lastClock,...extra});
      assert.equal(response.status,200,JSON.stringify(response.body));
      return response.body;
    };
    assert.equal((await work({})).status,401);
    assert.equal((await work(web,null,"1","visit_2")).status,404);
    assert.equal((await work(web)).body.phase,"ready");
    assert.equal((await work(web)).body.walkthrough.status,"exempt");
    assert.equal((await work(native,null,"2")).body.walkthrough.canStart,true);
    const editable = {...require("../scripts/visit-quote-sample")(), id:job.taskId};
    const originalVisit = {...original};
    Object.assign(original,editable);
    await pg.query("update bookings set estimate=$1,schedule=$2,client_name=$3,phone=$4,email=$5,address=$6,service=$7 where id='visit_1'",
      [editable.estimate,editable.schedule,editable.client_name,editable.phone,editable.email,editable.address,editable.service]);
    for (const session of [web,native]) {
      const ready = (await work(session)).body;
      assert.equal(ready.walkthrough.status,"optional");
      assert.equal(ready.walkthrough.canStart,true);
      assert.equal(ready.events.length,0);
    }
    const leaderQuote = await desk("visit-quote",null,web,job);
    assert.equal(leaderQuote.status,200);
    assert.equal(leaderQuote.body.comparison.original.total,editable.estimate.payment.totalCents);
    assert.equal((await desk("visit-quote",null,cleaner,job)).status,403);
    assert.equal((await work(web,{action:"on_the_way",id:crypto.randomUUID()})).status,400);
    await act(native,"prep",null,{note:"access:1"});
    assert.equal((await work(web)).body.preparation.access,true);
    assert.equal((await work(cleaner)).body.preparation,undefined);
    const active = await act(native,"clock_in");
    assert.equal(active.phase,"working");
    assert.equal(active.canViewWalkthrough,false);
    assert.deepEqual(active.customer,{phone:original.phone,email:original.email});
    const remaining = (await work(cleaner)).body;
    const start = active.events.find(e=>e.action === "clock_in");
    assert.deepEqual(remaining,{phase:"working",canManage:false,workedMinutes:0,closed:false,
      events:[{action:"clock_in",at:start.at,id:start.id}],lastClock:null});
    for (const action of ["clock_in","break_in","break_out","clock_out","note","prep","before","after"]) {
      assert.equal((await work(cleaner,{action,id:crypto.randomUUID(),canManage:true,employeeId:legacy})).status,403);
    }
    assert.equal((await admin({operation:"assign",...job,employeeIds:[legacy],leaderId:legacy})).status,409);
    assert.equal((await admin({operation:"demote",employeeId:legacy})).status,409);
    // Transfer control without restarting the shift. Even a designated leader
    // has no controls or private data when another leader is selected.
    assert.equal((await admin({operation:"promote",employeeId:worker})).status,200);
    assert.equal((await work(cleaner)).body.canManage,false);
    assert.equal((await desk("visit-quote",null,cleaner,job)).status,403);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[worker,legacy],leaderId:worker})).status,200);
    assert.equal((await desk("visit-contact",null,web,job)).status,403);
    await assert.rejects(dialBooking(dial),{statusCode:401});
    assert.equal((await work(cleaner)).body.lastClock,active.lastClock);
    assert.equal((await work(web,{action:"break_in",lastClock:active.lastClock,id:crypto.randomUUID()})).status,403);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[worker,legacy],leaderId:legacy})).status,200);
    delete original.service;
    Object.assign(original,originalVisit);
    await pg.query("update bookings set estimate=$1,schedule=$2,client_name=$3,phone=$4,email=$5,address=$6,service=null where id='visit_1'",
      [original.estimate,original.schedule,original.client_name,original.phone,original.email,original.address]);
    assert.equal((await work(web,{id:crypto.randomUUID(),action:"break_in",lastClock:null})).status,409);
    const paused = await act(web,"break_in",active.lastClock);
    assert.equal(paused.phase,"break");
    assert.equal((await work(cleaner)).body.phase,"break");
    assert.equal((await work(native,{id:crypto.randomUUID(),action:"clock_out",lastClock:paused.lastClock,finalWalkthrough:{outcome:"satisfied"}})).status,409);
    assert.equal(texts.length,1,"changing leaders must not text the customer");
    const note = {id:crypto.randomUUID(),action:"note",note:"Locker is empty"};
    await work(native,note);
    const retry = await work(web,note);
    assert.equal(retry.body.events.filter(e=>e.note).length,1);
    assert.equal(retry.body.lastClock,paused.lastClock);
    const editNote = (previousNote,noteText) => ({id:crypto.randomUUID(),action:"edit_note",noteId:note.id,previousNote,note:noteText});
    const at = retry.body.events.find(e=>e.id===note.id).at;
    const firstEdit = editNote(note.note,"Locker is locked");
    assert.equal((await work(cleaner,firstEdit)).status,403);
    assert.equal((await work(web,firstEdit,"2")).status,409);
    assert.equal((await work(native,{...firstEdit,noteId:paused.lastClock})).status,409);
    assert.equal((await work(web,{...firstEdit,note:" "})).status,400);
    assert.equal((await work(web,{...firstEdit,note:"a".repeat(2001)})).status,400);
    assert.equal((await work(native,firstEdit)).status,200);
    assert.equal((await work(web,firstEdit)).status,200);
    assert.equal((await work(web,editNote(note.note,"Stale edit"))).status,409);
    let latestNote=firstEdit.note;
    for (let n=1; n<=12; n++) {
      const nextNote = "Locker checked " + n;
      const result = await work(n%2 ? web : native,editNote(latestNote,nextNote));
      assert.equal(result.status,200, JSON.stringify(result.body));
      assert.equal(result.body.phase,"break");
      assert.equal(result.body.lastClock,paused.lastClock);
      assert.deepEqual(result.body.events.filter(e=>e.action==="note"),[{id:note.id,at,action:"note",note:nextNote}]);
      latestNote = nextNote;
    }
    const breakHistory = (await work(cleaner)).body;
    assert.deepEqual(breakHistory.events.map(e=>e.action),["clock_in","break_in"]);
    assert.doesNotMatch(JSON.stringify(breakHistory),/Locker|prep|note|[Pp]rice|totalCents|payment|\$/);
    assert.deepEqual((await work(cleaner,null,"2")).body.events,[]);
    assert.equal((await work(web,null,"2")).body.phase,"ready");
    assert.equal((await work(web,{...note,note:" "})).status,400);
    assert.equal((await work(web,{...note,action:"before",image:"abc"})).status,400);
    // Small JPEG with a frame and a scan for the private object store double.
    const image = Buffer.concat([Buffer.from("ffd8ffc0000b080001000101011100ffda0008010100003f00","hex"),Buffer.alloc(100),Buffer.from("ffd9","hex")]);
    const before = await act(web,"before",null,{image:image.toString("base64")});
    assert.ok(!("photo" in before.events.at(-1)));
    const photo = {taskId:job.taskId,visit:"1",eventId:before.events.at(-1).id};
    assert.equal((await desk("visit-photo",null,cleaner,photo)).status,403);
    assert.deepEqual((await desk("visit-photo",null,native,photo)).body,image);
    assert.deepEqual((await admin(null,{operation:"visit-photo",...photo,employeeId:legacy})).body,image);
    const prepare = (action,ids,session=web)=>work(session,{media:"prepare",action,ids});
    const finish = (action,id,session=web)=>work(session,{media:"complete",action,ids:[id]});
    const put = (slot,bytes) => {
      const path = slot.url.split("?")[0].replace("/upload/sign/","/");
      photos.set(path,bytes);
      return path;
    };
    const ids = Array.from({length:4},()=>crypto.randomUUID());
    const batch = await prepare("after",ids);
    assert.equal(batch.status,200);
    assert.equal(batch.body.uploads.length,4);
    assert.equal((await prepare("after",ids.concat(crypto.randomUUID()))).status,400);
    assert.equal((await prepare("after",[ids[0],ids[0]])).status,400);
    assert.equal((await prepare("clock_in",ids)).status,400);
    assert.equal((await prepare("after",[ids[0]],native)).body.uploads[0].url,batch.body.uploads[0].url);
    assert.equal((await prepare("after",[ids[0]],cleaner)).status,403);
    const bad = put(batch.body.uploads[1],Buffer.from("invalid"));
    assert.equal((await finish("after",ids[1])).status,400);
    assert(!photos.has(bad));
    put(batch.body.uploads[0],image);
    assert.equal((await finish("after",ids[0],cleaner)).status,403);
    assert.equal((await finish("after",ids[0],native)).status,200);
    assert.equal((await finish("after",ids[0])).status,200);
    assert.deepEqual((await prepare("after",[ids[0]])).body.uploads,[{id:ids[0],saved:true}]);
    assert.equal((await work(web)).body.events.filter(e=>e.id===ids[0]).length,1);
    const videoId = crypto.randomUUID();
    const slot = (await prepare("before_video",[videoId])).body.uploads[0];
    assert.match(slot.url,/staff-visit-videos\/[\da-f-]+\.mp4\?token=upload/);
    for (const invalid of [image,await mp4(61)]) {
      put(slot,invalid);
      assert.equal((await finish("before_video",videoId)).status,400);
    }
    const clip=await mp4(60);
    put(slot,clip);
    assert.equal((await finish("before_video",videoId)).status,200);
    const play = {...photo,eventId:videoId};
    assert.equal((await desk("visit-video",null,cleaner,play)).status,403);
    assert.equal((await desk("visit-photo",null,web,play)).status,404);
    assert.equal((await desk("visit-video",null,native,{...play,visit:"2"})).status,404);
    assert.match((await desk("visit-video",null,native,play)).body.url,/token=read/);
    assert.match((await admin(null,{operation:"visit-video",...play,employeeId:legacy})).body.url,/token=read/);
    const last = [];
    for(let n=1;n<=10;n++){
      const id=crypto.randomUUID();
      put((await prepare("before_video",[id])).body.uploads[0],clip);
      last.push(id);
    }
    for(const id of last.slice(0,-1)) assert.equal((await finish("before_video",id)).status,200);
    assert.equal((await finish("before_video",last.at(-1))).status,409);
    assert.equal((await prepare("before_video",[crypto.randomUUID()])).status,409);
    assert.equal((await prepare("after_video",[crypto.randomUUID()])).status,200);
    assert.equal((await work(web)).body.lastClock,paused.lastClock);
    const resumed = await act(web,"break_out",paused.lastClock);
    assert.equal(resumed.phase,"working");
    await act(native,"after",null,{image:image.toString("base64")});
    const finishVisit = {id:crypto.randomUUID(),action:"clock_out",lastClock:resumed.lastClock};
    for (const finalWalkthrough of [undefined, {}, {outcome:"other"}, {outcome:"concerns"},
      {outcome:"concerns",steps:"  \n"}, {outcome:"concerns",steps:"x".repeat(2001)}]) {
      assert.equal((await work(native,{...finishVisit,finalWalkthrough})).status,400);
    }
    assert.equal((await work(web)).body.phase,"working");
    const report = {outcome:"concerns",steps:"Recleaned the kitchen floor and checked it with the customer."};
    assert.equal((await work(native,{...finishVisit,finalWalkthrough:report})).status,409);
    assert.equal((await work(cleaner,{action:"checklist"})).status,403);
    const checklist = await work(native,{action:"checklist"});
    assert.equal(checklist.status,200);
    const duties = checklist.body.sections.flatMap(s=>s.groups.flatMap(g=>g.tasks));
    const answers = Object.fromEntries(duties.map(t=>[t.id,"complete"]));
    answers[duties[0].id] = "incomplete";
    const reasons = {[checklist.body.sections[0].id]:"Locked storage area"};
    const update = {action:"submit_checklist",version:checklist.body.version,answers,reasons};
    assert.equal((await work(cleaner,update)).status,403);
    assert.equal((await work(web,update)).status,200);
    assert.equal((await work(native)).body.checklistStatus,"submitted");
    assert.doesNotMatch(JSON.stringify((await work(cleaner)).body),/Locked storage|completion|checklistStatus/);
    const finished = await work(native,{...finishVisit,finalWalkthrough:{...report,steps:" "+report.steps+" "}});
    assert.equal(finished.body.phase,"done");
    assert.deepEqual(finished.body.events.at(-1).finalWalkthrough, report);
    assert.equal((await work(web,editNote(latestNote,"After clock-out"))).status,409);
    assert.equal((await work(native)).body.events.find(e=>e.id===note.id).note,latestNote);
    await act(web,"note",null,{note:"Supplies returned."});
    const retried = await work(web,{...finishVisit,finalWalkthrough:report});
    assert.equal(retried.body.events.filter(e=>e.finalWalkthrough).length,1);
    assert.equal((await work(native,{...finishVisit,finalWalkthrough:{outcome:"satisfied"}})).status,409);
    assert.doesNotMatch(JSON.stringify((await work(cleaner)).body),/Recleaned/);
    assert.equal((await work(cleaner)).body.phase,"done");
    // Set deterministic work and break lengths to check the totals independent of test speed.
    await pg.query(`update staff_desk_visit_work set events = (
      select jsonb_agg(jsonb_set(event, '{at}',to_jsonb('2030-04-12 14:00:00+00'::timestamptz +
        case event->>'action' when 'break_in' then interval '1 hour' when 'break_out' then interval '1 hour 20 minutes'
          when 'clock_out' then interval '2 hours' else interval '0' end)) order by pos)
      from jsonb_array_elements(events) with ordinality as a(event,pos)
    ) where employee_id=$1`, [legacy]);
    assert.equal((await work(native)).body.workedMinutes,100);
    const adminLog = await admin(null,{operation:"visit-work",taskId:job.taskId});
    assert.equal(adminLog.body.work.length,1);
    assert.deepEqual(adminLog.body.work[0].completion.reasons,reasons);
    assert.deepEqual(adminLog.body.work[0].credits.map(c=>[c.employeeId,c.workedMinutes]).sort(),[[legacy,100],[worker,100]].sort());
    const personal = (await work(cleaner)).body;
    assert.equal(personal.workedMinutes,100);
    assert.equal(personal.customer,undefined);
    assert.doesNotMatch(JSON.stringify(personal),/555-555|example@example|email|phone/i);
    assert.deepEqual(personal.events.map(e=>e.action),["clock_in","break_in","break_out","clock_out"]);
    for (const event of personal.events) assert.deepEqual(Object.keys(event).sort(),["action","at","id"]);
    assert.doesNotMatch(JSON.stringify(personal),/Recleaned|concerns|Walkthrough|Locker|photo|video|actorId|IMAN-|[Pp]rice|payment|\$/);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[legacy,worker,other],leaderId:legacy})).status,200);
    assert.equal(texts.length,1,"three professionals must be silent");
    await setup(other,password);
    const late = await signin(other,password);
    const notCredited = (await work(late)).body;
    assert.equal(notCredited.workedMinutes,0);
    assert.deepEqual(notCredited.events,[]);
    assert.equal((await desk("visit-quote",null,late,job)).status,403);
    assert.equal((await admin({operation:"assign",...job,employeeIds:[legacy,worker],leaderId:legacy})).status,200);
    assert.equal((await work(late)).status,404);
    assert.equal(adminLog.body.work.find(e=>e.employeeId===legacy).employeeName,"Morgan");
    assert.deepEqual(adminLog.body.work.find(e=>e.employeeId===legacy).events.find(e=>e.action==="clock_out").finalWalkthrough,report);
    assert.equal((await call("employees",{operation:"visit-work",taskId:job.taskId},null,web)).status,401);
    assert.doesNotMatch(JSON.stringify(adminLog.body),/storage\.example|session_hash|password_hash/);
    failText = true;
    const replacement = {...teamSave,employeeIds:[legacy,other]};
    assert.equal((await admin(replacement)).body.customerNotification.status,"failed");
    failText = false;
    assert.equal((await admin({...replacement,retryNotice:true})).body.customerNotification.status,"sent");
    assert.match(texts.at(-1).message,/Morgan and Sam/);
    assert.equal((await admin({...replacement,retryNotice:true})).body.customerNotification.status,"unchanged");
    assert.equal((await admin(teamSave)).body.customerNotification.status,"sent");
    original.status = "Completed";
    assert.equal((await work(web)).body.closed,true);
    assert.deepEqual((await work(cleaner)).body,{...personal,closed:true});
    assert.equal((await work(web,note)).status,409);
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
      await admin({operation:"assign",...job,employeeIds:[worker],leaderId:worker});
      return data;
    };
    try { assert.equal((await pdf(web)).status,404); }
    finally { builder.buildCleanerPdf = build; }
    assert.equal((await pdf(native)).status,404);
    assert.equal((await work(native)).status,404);
    assert.equal((await desk("visit-photo",null,web,photo)).status,404);
    assert.equal((await desk("visit-video",null,web,play)).status,404);
    assert.deepEqual((await admin(null,{operation:"visit-work",taskId:job.taskId})).body.work[0].credits,adminLog.body.work[0].credits);
    await admin({operation:"assign",...job,employeeIds:[worker,legacy],leaderId:legacy});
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
