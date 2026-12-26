// Disposable Staff Desk adapter for the loopback preview and its isolated tests.
// Work updates stay in PGlite. No sessions, storage uploads or outbound messages.
const fs = require("node:fs");
const { Readable } = require("node:stream");
const db = require("../api/booking/_additional-store");
const { cleaner } = require("../api/crm/_staff-work");
const fixture = require("./visit-quote-preview-store");

module.exports = async function clockFixture(options) {
  const f = await fixture(options);
  const {pg,ctx} = f;
  await pg.exec(`alter table staff_desk_employees add primary key (id), add column name text, add column email text;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
  for (const name of ["20261225020000_staff_visit_work","20261225030000_staff_visit_media",
    "20261225050000_staff_walkthrough_clock","20261225060000_optional_staff_walkthrough",
    "20261225070000_staff_final_walkthrough","20261225080000_staff_team_shift","20261225100000_staff_edit_work_note",
    "20261225120000_pending_walkthrough_clock","20261225130000_staff_completion_checklist"]) {
    await pg.exec(fs.readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"),"utf8"));
  }
  await pg.exec("update staff_desk_employees set is_shift_leader=true,email='leader@example.test' where id='IMAN-000001'; update staff_desk_assignments set leader_id='IMAN-000001';");
  f.store.decisionLeader = async row => (await pg.query("select leader_email from staff_desk_plan_decisions where booking_id=$1 and version=$2 and status=$3",
    [row.booking_id,row.version,row.status])).rows[0]?.leader_email;
  db.request = async path => {
    const [table,qs] = path.split("?");
    if (table === "staff_visit_quotes") {
      const id = new URLSearchParams(qs).get("booking_id").slice(4,-1);
      return (await pg.query("select * from staff_visit_quotes where booking_id=$1 and status in ('approved','kept')",[id])).rows;
    }
    if (table !== "staff_desk_visit_work") throw Error("Sample work only");
    const q = new URLSearchParams(qs);
    if (!q.has("visit")) return (await pg.query("select * from staff_desk_visit_work where booking_id=$1 order by visit",
      [q.get("booking_id").slice(3)])).rows;
    return (await pg.query("select * from staff_desk_visit_work where booking_id=$1 and visit=$2",
      ["booking_id","visit"].map(k => q.get(k).slice(3)))).rows;
  };
  db.rpc = async (name,args) => {
    if (!["staff_desk_log_work","staff_desk_edit_note","staff_desk_walkthrough","staff_desk_clock_out","staff_desk_save_completion"].includes(name)) throw Error("Sample work only");
    const keys = Object.keys(args).map((key,i) => key + " => $" + (i+1)).join();
    return (await pg.query("select " + name + "(" + keys + ") as result",Object.values(args))).rows[0].result;
  };
  async function work(id,body,employee) {
    if (body && (body.media || !["note","edit_note","prep","clock_in","break_in","break_out","clock_out","checklist","save_checklist","submit_checklist"].includes(body.action))) {
      throw Error("Media uploads are disabled in the local preview.");
    }
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
      method:body ? "POST" : "GET", query:{operation:"visit-work"}
    });
    const res = {setHeader(){},end(data){this.result = JSON.parse(data);}};
    const context = ctx(id,employee);
    context.canManage = context.employeeId === "IMAN-000001";
    await cleaner(req,res,context,async () => {});
    return res.result;
  }
  async function reset(id) {
    await pg.query("delete from staff_desk_visit_work where booking_id=$1",[id]);
    await f.reset(id);
  }
  return {...f,work,reset};
};
