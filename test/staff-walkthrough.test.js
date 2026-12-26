const assert = require("node:assert/strict");
const {randomUUID} = require("node:crypto");
const fixture = require("../scripts/visit-clock-preview-store");
const {editable} = require("../api/crm/_visit-pricing");
const sample = require("../scripts/visit-quote-sample");

async function run() {
  const {pg,work,staff,reset,bookings,sent,service} = await fixture();
  const id = "sample-deep", partner = "IMAN-000002", revised = "sample-discount";
  const start = {id:randomUUID(), action:"clock_in"};
  const decision = action => service.customer({action,token:sent.get(revised).token,grease:true,authorizeHold:true});
  async function blocked(key, state) {
    const before = await work(key);
    assert.equal(before.walkthrough.status,state);
    assert.equal(before.walkthrough.canStart,false);
    await assert.rejects(work(key,{...start,walkthrough:{canStart:true},editable:false}),/Clock-in is locked/);
    assert.deepEqual((await work(key)).events,before.events);
  }
  try {
    const custom = sample();
    custom.estimate.payment.totalCents = 12345;
    assert.equal(editable(custom),false);
    assert.equal(editable({...sample(),service:"hourly"}),false);
    assert.equal(editable({...sample(),estimate:{}}),false);
    for (const service of ["move","post","recurring","deep"]) {
      const key = "sample-" + service;
      const before = await work(key);
      assert.equal(before.walkthrough.status,"optional");
      assert.equal(before.walkthrough.canStart,true);
      const estimate = structuredClone(bookings.get(key).estimate);
      const {version} = await staff(key);
      const edits = {"0/kitchens:1/grease":"some"};
      const {digest} = await staff(key,{action:"calculate",version,edits});
      const direct = await work(key,start);
      assert.equal(direct.phase,"working");
      assert.equal(direct.canViewWalkthrough,false);
      assert.deepEqual((await work(key,start)).events.map(event => event.action),["clock_in"]);
      const second = await work(key,null,partner);
      assert.equal(second.phase,"working");
      assert.equal(second.walkthrough,undefined);
      // A form left open on a teammate's phone cannot send a late revision.
      await assert.rejects(staff(key,{action:"confirm",version,edits,digest},partner),/already clocked in/);
      await assert.rejects(work(key,{...start,id:randomUUID()},partner),/shift leader/);
      assert.equal((await pg.query("select 1 from staff_visit_quotes where booking_id=$1",[key])).rows.length,0);
      assert.deepEqual(bookings.get(key).estimate,estimate);
      assert.equal(sent.has(key),false);
      await reset(key);
    }
    // A draft and notes leave both choices available to the team.
    const {version} = await staff(id);
    const {digest} = await staff(id,{action:"calculate",version,edits:{}});
    assert.equal((await work(id,{action:"note",note:"Ready to check",id:randomUUID()})).walkthrough.canStart,true);
    assert.equal((await work(id,null,partner)).walkthrough,undefined);
    await assert.rejects(staff(id,{action:"confirm",version,digest,edits:{}},partner),/shift leader/);
    await staff(id,{action:"confirm",version,digest,edits:{}});
    assert.equal(sent.has(id),false);
    assert.equal((await work(id)).walkthrough.status,"matched");
    assert.equal((await work(id,start)).phase,"working");
    assert.equal((await work(id)).canViewWalkthrough,true);
    assert.equal((await work(id,start)).events.length,2);
    assert.equal((await work(id,null,partner)).phase,"working");
    // A change between reading the booking and writing the clock cannot slip through.
    await pg.query("update bookings set address='Changed' where id=$1",[id]);
    await assert.rejects(work(id,start),/booking changed/);
    bookings.get(id).address = "Changed";
    assert.equal((await work(id)).canViewWalkthrough,false);
    await assert.rejects(work(id,start),/Clock-in is locked/);
    // An active cleaner can still take breaks and leave.
    let lastClock = start.id;
    for (const action of ["break_in","break_out","clock_out"]) {
      const next = await work(id,{id:randomUUID(),action,lastClock,
        ...(action === "clock_out" ? {finalWalkthrough:{outcome:"not_completed",steps:"discard"}} : {})});
      lastClock = next.lastClock;
    }
    assert.equal((await work(id)).phase,"done");
    assert.deepEqual((await work(id)).events.at(-1).finalWalkthrough,{outcome:"not_completed"});
    await reset("sample-move");
    const checkedIn = await work("sample-move",start);
    const happy = await work("sample-move",{id:randomUUID(),action:"clock_out",lastClock:checkedIn.lastClock,
      finalWalkthrough:{outcome:"satisfied",steps:"discard"}});
    assert.deepEqual(happy.events.at(-1).finalWalkthrough,{outcome:"satisfied"});

    await reset(revised);
    await blocked(revised,"pending");
    await pg.query("update staff_visit_quotes set delivery='failed' where booking_id=$1",[revised]);
    await blocked(revised,"failed");
    await pg.query("update staff_visit_quotes set status='processing' where booking_id=$1",[revised]);
    await blocked(revised,"processing");
    await pg.query("update staff_visit_quotes set status='pending',expires_at=now() where booking_id=$1",[revised]);
    await blocked(revised,"expired");
    for (const action of ["kept","approved"]) {
      await reset(revised);
      assert.equal((await decision(action)).status,action);
      const ready = (await work(revised)).walkthrough;
      assert.equal(ready.status,action);
      assert.equal(ready.canStart,true);
      assert.equal((await work(revised,start)).phase,"working");
      assert.equal((await work(revised,null,partner)).phase,"working");
      await assert.rejects(work(revised,start,partner),/shift leader/);
    }
    console.log("Staff Desk walkthrough, team clocks, customer decisions, expiry and booking changes passed.");
  } finally { await pg.close(); }
}
run().catch(error => {console.error(error); process.exitCode = 1;});
