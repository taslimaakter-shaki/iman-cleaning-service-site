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
    await assert.rejects(work(key,start),/Clock-in is locked/);
    assert.deepEqual((await work(key)).events,before.events);
  }
  try {
    const custom = sample();
    custom.estimate.payment.totalCents = 12345;
    assert.equal(editable(custom),false);
    assert.equal(editable({...sample(),service:"hourly"}),false);
    assert.equal(editable({...sample(),estimate:{}}),false);
    for (const service of ["move","post","recurring","deep"]) {
      await blocked("sample-" + service,"required");
    }
    // Opening the walkthrough, saving notes or calculating alone cannot unlock the timer.
    const {version} = await staff(id);
    const {digest} = await staff(id,{action:"calculate",version,edits:{}});
    assert.equal((await work(id,{action:"note",note:"Ready to check",id:randomUUID()})).walkthrough.canStart,false);
    await blocked(id,"required");
    await staff(id,{action:"confirm",version,digest,edits:{}});
    assert.equal(sent.has(id),false);
    assert.equal((await work(id,null,partner)).walkthrough.status,"matched");
    assert.equal((await work(id,start)).phase,"working");
    assert.equal((await work(id,start)).events.length,2);
    assert.equal((await work(id,null,partner)).phase,"ready");
    // A change between reading the booking and writing the clock cannot slip through.
    await pg.query("update bookings set address='Changed' where id=$1",[id]);
    await assert.rejects(work(id,start,partner),/booking changed/);
    bookings.get(id).address = "Changed";
    assert.equal((await work(id,null,partner)).walkthrough.status,"outdated");
    await assert.rejects(work(id,start,partner),/Clock-in is locked/);
    // An active cleaner can still take breaks and leave.
    let lastClock = start.id;
    for (const action of ["break_in","break_out","clock_out"]) {
      const next = await work(id,{id:randomUUID(),action,lastClock});
      lastClock = next.lastClock;
    }
    assert.equal((await work(id)).phase,"done");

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
      assert.equal((await work(revised,null,partner)).phase,"ready");
      assert.equal((await work(revised,start,partner)).phase,"working");
    }
    console.log("Staff Desk walkthrough, team clocks, customer decisions, expiry and booking changes passed.");
  } finally { await pg.close(); }
}
run().catch(error => {console.error(error); process.exitCode = 1;});
