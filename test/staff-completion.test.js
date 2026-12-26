const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const {build,review} = require("../api/crm/_completion");
const fixture = require("../scripts/visit-clock-preview-store");
const sample = require("../scripts/visit-quote-sample");
const catalog = require("../api/crm/_service-tasks.json");
const all = report => report.sections.flatMap(s => s.groups.flatMap(g => g.tasks));
const labels = section => section.groups.flatMap(g => g.tasks.map(t => t.label)).join(" ");

async function test() {
  assert.deepEqual(require("../scripts/build-service-checklists")(),catalog,"Run node scripts/build-service-checklists.js");
  const deep = sample();
  const report = build(deep);
  assert.equal(report.sections.length,4);
  assert.doesNotMatch(JSON.stringify(report),/window|guarantee|\$|inside cabinets|oven interior|refrigerator interior|totalCents|@/i);
  assert.match(report.instructions.at(-1).value,/stovetop/);
  Object.assign(deep.estimate.units[0],{kitchens:1,halfBathrooms:1,oven:"yes",dishwasher:"empty",smallAirFryer:"yes",
    refrigerator:"not-empty",cabinets:"yes"});
  const kitchen = labels(build(deep).sections[0]);
  for (const match of [/oven interior/,/refrigerator interior/,/inside cabinets/,/dishwasher/,/air fryer/]) assert.match(kitchen,match);
  assert.doesNotMatch(labels(build(deep).sections.find(s => s.kind === "halfBathrooms")),/shower|bathtub/i);
  const move = sample("move");
  const unit = move.estimate.units[0];
  unit.kitchens = 2;
  unit.movingKitchens.push({excludeCabinets:"yes",excludeOven:"yes",excludeRefrigerator:"yes"});
  const moving = build(move);
  for (const s of moving.sections) {
    assert.match(labels(s),/accessible window tracks/);
    assert.match(labels(s),/inside glass of safely reachable windows/);
  }
  assert.match(labels(moving.sections[0]),/inside the oven/);
  assert.doesNotMatch(labels(moving.sections[1]),/inside the oven|inside empty cabinets|empty refrigerator/i);
  const recurring = build(sample("recurring",2));
  assert.equal(recurring.sections.length,8);
  assert.match(recurring.sections[4].title,/Second floor/);
  assert.equal(new Set(all(recurring).map(t=>t.id)).size,all(recurring).length);
  assert.doesNotMatch(JSON.stringify(build(sample("post"))),/inside refrigerator|inside oven/);
  const extra = {confirmedAt:"now",quote:{serviceKey:"hourly",pkg:{serviceLabel:"Extra work"},priorities:["Pantry"]}};
  deep.estimate.addedServices = [extra,{...extra,confirmedAt:null},{...extra,status:"canceled"},{...extra,kind:"visit_revision"}];
  assert.equal(build(deep).sections.filter(s => s.title.includes("Extra work")).length,1);

  const {pg,work,reset,service,sent,confirmationTexts} = await fixture();
  const id = "sample-review";
  try {
    const permissions = (await pg.query("select has_function_privilege('anon',oid,'execute') as anon,has_function_privilege('authenticated',oid,'execute') as customer,has_function_privilege('service_role',oid,'execute') as server from pg_proc where proname='staff_desk_save_completion'")).rows[0];
    assert.deepEqual(permissions,{anon:false,customer:false,server:true});
    for (const decision of ["kept","approved"]) {
      await reset(id);
      await assert.rejects(work(id,{action:"checklist"}),/Start or resume/);
      const shift = await work(id,{id:randomUUID(),action:"clock_in",confirmPending:true});
      const finish = {id:randomUUID(),action:"clock_out",lastClock:shift.lastClock,finalWalkthrough:{outcome:"satisfied"}};
      await assert.rejects(work(id,finish),/Submit the cleaning checklist/);
      const original = await work(id,{action:"checklist"});
      assert.equal(original.sections.filter(s=>s.kind==="bedrooms").length,1);
      await service.customer({action:decision,token:sent.get(id).token,grease:true,authorizeHold:true});
      await assert.rejects(work(id,finish),/Submit the cleaning checklist/);
      const texts = confirmationTexts.length;
      const draft = await work(id,{action:"checklist"});
      assert.equal(draft.sections.filter(s=>s.kind==="bedrooms").length,decision==="approved"?2:1);
      const tasks = all(draft);
      const answers = Object.fromEntries(tasks.map(t=>[t.id,"complete"]));
      const key = tasks[0].id;
      const [kitchen,bathroom] = draft.sections;
      const kitchen2 = kitchen.groups[1].tasks[0].id;
      const bath = bathroom.groups[0].tasks[0].id;
      assert.throws(()=>review(draft.sections,{bogus:"complete"},{},false),/Unknown/);
      assert.throws(()=>review(draft.sections,{[key]:"incomplete"},{[kitchen.id]:"X".repeat(1001)},false),/1,000/);
      assert.throws(()=>review(draft.sections,answers,{[kitchen.id]:"No incomplete tasks"},false),/Unknown/);
      const save = {action:"save_checklist",version:draft.version,answers:{[key]:"incomplete"},reasons:{}};
      const saved = await work(id,save);
      assert.equal(saved.counts.remaining,tasks.length-1);
      assert.equal(saved.counts.missingReasons,1);
      assert.deepEqual((await work(id,{action:"checklist"})).answers,saved.answers);
      await assert.rejects(work(id,save),/changed/);
      const submit = {action:"submit_checklist",version:saved.version,sections:[],answers:{},reasons:{}};
      await assert.rejects(work(id,submit),/Review every task/);
      answers[key] = answers[kitchen2] = answers[bath] = "incomplete";
      const reasons = {[kitchen.id]:"  Part of the kitchen was blocked.  ",[bathroom.id]:"   "};
      await assert.rejects(work(id,{...submit,answers,reasons}),/Review every task/);
      reasons[bathroom.id] = "Fixture is being repaired.";
      const done = await work(id,{...submit,answers,reasons});
      assert.equal(done.reasons[kitchen.id],"Part of the kitchen was blocked.");
      assert.equal(done.reasons[bathroom.id],reasons[bathroom.id]);
      assert.equal(Object.keys(done.reasons).length,2);
      assert.ok(done.submittedAt);
      assert.equal(done.employeeId,"IMAN-000001");
      assert.deepEqual(done.counts,{total:tasks.length,remaining:0,complete:tasks.length-3,incomplete:3,missingReasons:0});
      assert.equal((await work(id)).phase,"working");
      const summary = require("../api/booking/_work-summary");
      await assert.rejects(summary.load({id},{beforeCompletion:true}),/clock out/);
      const closed = await work(id,finish);
      assert.equal(closed.phase,"done");
      assert.equal(closed.events.length,2);
      const visit = (await summary.load({id},{beforeCompletion:true})).visits[0];
      assert.equal(visit.rooms[0].pending,2);
      assert.equal(visit.rooms[0].reason,done.reasons[kitchen.id]);
      assert.equal(visit.clock.breakMinutes,0);
      assert.doesNotMatch(JSON.stringify(visit), /IMAN-000001|satisfied|finalWalkthrough/);
      assert.notEqual((await pg.query("select status from bookings where id=$1",[id])).rows[0].status,"Completed");
      assert.equal(confirmationTexts.length,texts);
      await assert.rejects(work(id,{...save,version:done.version}),/Start or resume/);
      assert.deepEqual(await work(id,{action:"checklist"}),done);
    }
  } finally { await pg.close(); }
  console.log("Required pre-clock-out checklists passed.");
}
test().catch(error => { console.error(error); process.exitCode=1; });
