const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const base = path.resolve('api/crm');
const shared = require('../api/booking/_shared');
let result, calls = [], booking = { id:'MOCK', status:'Completed', estimate:{payment:{status:'paid'}} };
const moduleMock = {exports:{}};
vm.runInNewContext(fs.readFileSync(path.join(base,'[action].js'),'utf8'), {
  module:moduleMock, exports:moduleMock.exports, process:{env:{ADMIN_TOKEN:'test-only'}}, URL, Date, Intl, console,
  require:name => name === '../booking/_shared' ? {...shared,json:(_,status,body)=>{result={status,body};},readJsonBody:async r=>r.body,getBooking:async id=>id === booking.id ? booking : null,updateBookingEstimate:async(id,estimate)=>{booking.estimate=estimate;}} :
    name === '../booking/_additional-approval' ? { staffAction:async(b,body)=>{calls.push(body);return {order:{id:'ORDER',status:'draft'}};},crmOrders:async()=>[], completeOrder:async()=>({approval_source:'staff',completionTransitionApplied:true}),customerOrder:o=>o,trackingFor:()=>({})} :
    name === '../booking/_completion-receipt' ? {sendCompletionReceipt:async options=>{calls.push(options);return {status:'sent'};}} :
    name === '../booking/_additional-invoice' ? {sendAdditionalWorkInvoice:async()=>{throw new Error('Staff completion must not send a standalone invoice');}} :
    name === '../booking/_review-request' ? {cancelPendingReviewRequest:async()=>({status:'not_scheduled'})} :
    name.startsWith('.') ? require(path.resolve(base,name)) : require(name)
});
(async()=>{
  const handler=moduleMock.exports,response={setHeader(){}};
  const request={query:{action:'additional-work'},method:'POST',headers:{host:'example.test'},body:{bookingId:'MOCK',staffAction:'prepare',teamMembers:2,hours:1.5,hourlyRate:'90'}};
  await handler(request,response);assert.equal(result.status,401);assert.equal(calls.length,0);
  request.headers['x-admin-token']='test-only';request.headers.origin='https://other.test';
  await handler(request,response);assert.equal(result.status,403);assert.equal(calls.length,0);
  request.headers.origin='https://example.test';request.body.bookingId='OTHER';
  await handler(request,response);assert.equal(result.status,404);assert.equal(calls.length,0);
  request.body.bookingId='MOCK';await handler(request,response);assert.equal(result.status,200);assert.equal(calls.length,1);
  assert.equal(calls[0].hourlyRate,'90');assert.equal(booking.estimate.additionalWork.staffPlanned,true);
  request.body.staffAction='approve';await handler(request,response);assert.equal(result.status,200);assert.equal(calls.length,2);
  request.body={bookingId:'MOCK',invoiceAction:'send_original'};await handler(request,response);assert.equal(result.body.invoice.status,'sent');assert.equal(calls.at(-1).abandonAdditionalWork,true);
  request.body={bookingId:'MOCK',completionAction:'complete',orderId:'mock'};await handler(request,response);assert.equal(result.status,200);assert.equal(result.body.invoice.status,'combined_with_payment');
  assert.throws(()=>handler._test.completionReviewChoice({planAdditionalWork:true,sendReviewRequest:true},'Completed'),/not both/);
  console.log('Staff additional-work API: admin-only, same-origin, booking ownership, action routing and review suppression passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
