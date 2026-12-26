const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { timing,data,load } = require("../api/booking/_work-summary");
const { sample } = require("../scripts/preview-final-email");
const db = require("../api/booking/_additional-store");
const receipts = require("../api/booking/_completion-receipt");
const { sendCombinedInvoice } = require("../api/booking/_combined-invoice");
const { send } = require("../api/crm/_external-payment-notifications");

async function test() {
  const { booking, row } = sample();
  row.events.splice(1,0,{action:"note",note:"Private note"}, {action:"before",url:"Private media"});
  row.events.at(-1).finalWalkthrough = {steps:"Private concern"};
  const result = data(booking,[row]);
  const {clock,rooms} = result.visits[0];
  assert.equal(clock.workMinutes,240);
  assert.equal(clock.breakMinutes,15);
  assert.equal(clock.breaks.length,1);
  assert.equal(rooms[0].pending,2);
  assert.equal(rooms[0].reason,row.completion.reasons["1"]);
  assert.equal(rooms.filter(r=>r.reason).length,1);
  assert.doesNotMatch(JSON.stringify(result),/private|finalWalkthrough|instructions|IMAN-SAMPLE|@|Please start|photo/i);
  const clocks = ["clock_in","break_in","break_out","break_in","break_out","clock_out"];
  // Fall-back in New York. Two breaks in a real three-hour shift.
  const events = ["04:30","05:55","06:05","06:45","07:00","07:30"].map((time,i)=>({
    action:clocks[i],at:"2026-11-01T"+time+":00Z"}));
  assert.equal(timing(events).workMinutes,155);
  assert.equal(timing(events).breakMinutes,25);
  assert.equal(timing([events[0],events.at(-1)]).breaks.length,0);
  assert.throws(()=>timing(events.slice(1)),/recorded times/);
  assert.throws(()=>timing([events[0],events[2],events[1],events[5]]),/recorded times/);
  for (const change of [{answers:{}},{outdated:true},{reasons:{}},{customerSummary:false}]) {
    assert.throws(()=>data(booking,[{...row,completion:{...row.completion,...change}}]),/recorded times/);
  }
  const two = structuredClone(booking);
  two.estimate.secondVisitSchedule = "2030-04-17T13:00:00Z";
  assert.throws(()=>data(two,[row]),/recorded times/);
  assert.deepEqual(data(two,[{...row,visit:2},row]).visits.map(v=>v.number),[1,2]);
  assert.equal(data(booking,[{phase:"done"}]),null);
  const email = receipts.buildCompletionReceiptEmail({...booking,client_name:"Avery<fake> R"},Buffer.from("invoice"),Buffer.from("report"));
  assert.match(email.subject,/final paid invoice and work summary/);
  assert.match(email.html,/Avery&lt;fake&gt;/);
  for (const body of [email.html,email.text]) {
    assert.match(body,/100% Satisfaction Guarantee/);
    assert.match(body,/within 24 hours of service completion/);
    assert.match(body,/complimentary reclean/);
    assert.match(body,/work summary explains why any tasks were left unfinished/);
    assert.match(body,/doesn’t cover a return visit.*restricted access or unsafe conditions/);
    assert.match(body,/you and our team agreed to leave out/);
    assert.match(body,/imancleaningservice.com\/service-concern/);
    assert.match(body,/929-232-1930/);
  }
  const invoiceOnly = receipts.buildCompletionReceiptEmail(booking,Buffer.from("invoice"));
  assert.doesNotMatch(invoiceOnly.text + invoiceOnly.html,/work summary/i);
  assert.match(invoiceOnly.text,/restricted access or unsafe conditions/);
  assert.equal(receipts.buildCompletionReceiptEmail({...booking,email:"x\nbcc: other"},Buffer.from("a")),null);

  const sent = [], actions = [];
  require("../api/quote/_shared").getGoogleClients = () => ({gmail:{users:{messages:{
    send:async ({requestBody})=>{
      assert.equal(booking.status,"Completed");
      sent.push(Buffer.from(requestBody.raw,"base64url").toString());
      actions.push("final email");
      return {data:{id:"local"}};
    }
  }}}});
  let rows = [];
  db.request = async query => {
    if (query.startsWith("staff_desk_assignments?")) return [{leader_id:"leader"}];
    assert.match(query,/^staff_desk_visit_work\?/);
    return rows;
  };
  await assert.rejects(load(booking,{beforeCompletion:true}),/completed team shift/);
  const assertPair = () => {
    const raw = sent.at(-1);
    assert.equal(raw.match(/Content-Type: application\/pdf/g).length,2);
    assert.equal(raw.match(/Content-Disposition: attachment/g).length,2);
    assert.match(raw,/IMAN-Work-Summary-/);
    for (const part of raw.split("Content-Type: application/pdf").slice(1)) {
      assert.equal(Buffer.from(part.split("\r\n\r\n")[1],"base64").subarray(0,4).toString(),"%PDF");
    }
  };
  // Run the CRM completion route with only simulated storage, payment and mail.
  const route = {exports:{}};
  let http, claimed=false;
  const local = {env:{ADMIN_TOKEN:"unit",SUPABASE_URL:"https://example.invalid",SUPABASE_SERVICE_ROLE_KEY:"unit"}};
  const shared = require("../api/booking/_shared");
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,"../api/crm/[action].js"),"utf8"),{
    module:route, exports:route.exports, URL, Date, Intl, console, process:local,
    require:name=>{
      if (name==="../booking/_shared") return {...shared,readJsonBody:async req=>req.body,
        json:(_,status,body)=>{http={status,body};}, getBooking:async()=>booking,
        updateBooking:async (_,changes)=>{Object.assign(booking,changes);actions.push(booking.status);}};
      if (name==="./_visit-pricing") return {eligible:()=>false};
      if (name==="../booking/_payments") return {captureRemainingBalance:async()=>{
        actions.push("payment");return {status:"already_captured"};}};
      if (name==="../booking/_review-request") return {cancelPendingReviewRequest:async()=>({status:"not_scheduled"})};
      if (name==="../booking/_completion-receipt") return {sendCompletionReceipt:options=>
        receipts.sendCompletionReceipt({...options,claim:async()=>{
          if (claimed) return {claimed:false,receipt:{status:"already_sent"}};
          claimed=true;return {claimed:true,receipt:{claim:"local"},booking};
        },finish:async(_,token,result)=>result})};
      return name.startsWith(".") ? require(path.resolve(__dirname,"../api/crm",name)) : require(name);
    }
  });
  const complete = async()=>route.exports({method:"PATCH",query:{action:"bookings"},
    headers:{"x-admin-token":"unit",host:"example.test",origin:"https://example.test"},
    body:{id:booking.id,status:"Completed",sendReviewRequest:false}}, {setHeader(){}});
  booking.status = "In progress";
  rows=[{...row,phase:"working"}];
  await complete();
  assert.equal(http.status,409);
  assert.deepEqual(actions,[]);
  rows=[row];
  assert.equal((await receipts.sendCompletionReceiptEmail(booking)).status,"skipped");
  assert.equal(sent.length,0);
  await complete();
  assert.equal(http.status,200,JSON.stringify(http.body));
  assert.deepEqual(actions,["payment","Completed","final email"]);
  assertPair();
  assert.match(sent[0],/IMAN-Cleaning-Final-Invoice/);
  await complete();
  assert.equal(sent.length,1);
  const order = {id:"sample-added",booking_id:booking.id,status:"paid",paid_at:"2030-04-15T16:32:00Z",
    amount_cents:8000,team_members:1,total_minutes:60};
  const combined=await sendCombinedInvoice({snapshot:{invoice_booking:booking,invoice_orders:[order]},order_id:order.id,revision:1});
  assert.equal(combined.status,"sent");
  assertPair();
  assert.match(sent[1],/Message-ID: <combined-sample-added-1@imancleaningservice.com>/);
  const manual = await send(booking,{remainingCents:0,reference:"TEST-1",method:"cash",amountCents:36000,
    totalCents:36000,cumulativePaidCents:36000,confirms:true},"email");
  assert.equal(manual.status,"sent");
  assertPair();
  rows=[{...row,completion:{...row.completion,reasons:{}}}];
  assert.equal((await receipts.sendCompletionReceiptEmail(booking)).status,"failed");
  assert.equal(sent.length,3);
  console.log("Work summaries passed: shift times, room reasons, privacy, CRM timing, paid email attachments and retries.");
}
test().catch(error=>{console.error(error);process.exitCode=1;});
