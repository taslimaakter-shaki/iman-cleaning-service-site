const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { buildCleanerAssignmentSms, canNotifyPair } = require("../api/crm/_assignment-text");
const shared = require("../api/booking/_shared");
const db = require("../api/booking/_additional-store");
const messages = [];
const booking = {
  id:"sample", status:"Confirmed", schedule:"2030-05-16T14:30:00Z", phone:"+12125550110",
  estimate:{payment:{status:"deposit_paid",paidCents:12000},arrivalPreference:{flexible:true}}
};
const pair = ["Zoe Park (Shift Leader Cleaner)","Ana D. · IMAN-000001 · Cleaner"];
const message = buildCleanerAssignmentSms(booking,pair);
assert.match(message,/Your assigned cleaning professionals are Ana D. and Zoe Park\./);
assert.doesNotMatch(message,/10:30|leader|cleaner|IMAN-0/i);
assert.equal(message,buildCleanerAssignmentSms(booking,pair.slice().reverse()));
assert.throws(()=>buildCleanerAssignmentSms(booking,["Ana","Zoe staff@example.test"]));
assert.throws(()=>buildCleanerAssignmentSms(booking,["Ana"]));
assert.equal(canNotifyPair({...booking,status:"Completed"},pair),false);
assert.equal(canNotifyPair({...booking,status:"Cancelled"},pair),false);
assert.equal(canNotifyPair(booking,["Ana","Zoe","Lee"]),false);
shared.getBooking = async () => booking;
shared.updateBookingEstimate = async (_,estimate) => { booking.estimate = estimate; };
shared.updateBooking = async (_,patch) => Object.assign(booking,patch);
db.request = async () => [];
require("../api/crm/_communications").sendCustomerMessage = async body => { messages.push(body); return {}; };
process.env.ADMIN_TOKEN="sample-only";
const crm = require("../api/crm/[action]");
async function assign(cleanerNames) {
  const body = {id:booking.id,assignmentAction:"save",cleanerNames};
  const req = Object.assign(Readable.from([JSON.stringify(body)]),
    {method:"PATCH",query:{action:"bookings"},headers:{"x-admin-token":process.env.ADMIN_TOKEN}});
  const response = {setHeader(){},end(text){this.data=JSON.parse(text);}};
  await crm(req,response);
  return response;
}
async function run() {
  assert.equal((await assign(["Ana"])).data.customerNotification.status,"not_applicable");
  assert.equal(messages.length,0);
  assert.equal((await assign(pair)).data.customerNotification.status,"sent");
  assert.equal(messages[0].message,message);
  assert.equal((await assign(["Ana D.","Zoe Park"])).data.customerNotification.status,"already_sent");
  assert.equal((await assign(["Ana D.","Zoe Park","Lee"])).data.customerNotification.status,"not_applicable");
  assert.equal((await assign([])).data.customerNotification.status,"not_applicable");
  assert.equal(messages.length,1);
  db.request = async () => [{employee_ids:["IMAN-000001","IMAN-000002"]}];
  assert.equal((await assign(["Other","Pair"])).statusCode,409);
  assert.equal(messages.length,1);
  console.log("Two-person customer texts passed with simulated delivery and no role labels.");
}
run().catch(err=>{console.error(err);process.exitCode=1;});
