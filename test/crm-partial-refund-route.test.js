const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const base=path.resolve('api/crm'),shared=require('../api/booking/_shared');
let result,reads=0,actions=0;
const booking={id:'BK-TEST',status:'Completed',estimate:{payment:{status:'paid'},partialRefunds:[{id:'refund',status:'succeeded'}]}};
const m={exports:{}};
vm.runInNewContext(fs.readFileSync(path.join(base,'[action].js'),'utf8'),{
  module:m,exports:m.exports,process:{env:{ADMIN_TOKEN:'test-only'}},URL,Date,Intl,console,
  require:name=>name==='../booking/_shared'?{...shared,json:(_,status,body)=>{result={status,body};},readJsonBody:async r=>r.body,getBooking:async id=>{reads++;return id===booking.id?booking:null;}}:
    name==='./_partial-refund'?{handle:async(b,body)=>{assert.equal(b.id,booking.id);assert.equal(body.reason,'Adjustment');actions++;return{ok:true};}}:
    name.startsWith('.')?require(path.resolve(base,name)):require(name)
});
(async()=>{
  const handler=m.exports,response={setHeader(){}},request={query:{action:'partial-refund'},method:'POST',headers:{host:'example.test'},body:{bookingId:booking.id,operation:'preview',reason:'Adjustment'}};
  await handler(request,response);assert.equal(result.status,401);assert.equal(reads,0);assert.equal(actions,0);
  request.headers['x-admin-token']='test-only';request.headers.origin='https://other.test';
  await handler(request,response);assert.equal(result.status,403);assert.equal(reads,0);
  request.headers.origin='https://example.test';request.method='GET';await handler(request,response);assert.equal(result.status,405);
  request.method='POST';request.body.bookingId='missing';await handler(request,response);assert.equal(result.status,404);assert.equal(actions,0);
  request.body.bookingId=booking.id;await handler(request,response);assert.equal(result.status,200);assert.equal(actions,1);
  request.query.action='bookings';request.method='PATCH';request.body={id:booking.id,status:'Cancelled'};
  await handler(request,response);assert.equal(result.status,409,'A refunded completed booking cannot enter the cancellation flow');assert.equal(actions,1);
  const rescheduling=require('../api/booking/_rescheduling'),payments=require('../api/booking/_payments');
  await assert.rejects(rescheduling.beginCancellation(booking,'iman'),/stays Completed/);
  await assert.rejects(payments.refundBookingPayment({booking,amountCents:100,stripeCall:()=>{throw new Error('Must not contact Stripe');}}),/partial-refund/);
  console.log('Partial-refund API: admin-only, same-origin, POST-only, booking lookup and cancellation isolation passed.');
})().catch(error=>{console.error(error);process.exitCode=1;});
