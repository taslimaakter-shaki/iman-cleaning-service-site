const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const base = path.resolve('api/crm'), shared = require('../api/booking/_shared');
let result, reads=0, actions=0, captures=0, receipts=0;
const booking={id:'BK-TEST',status:'Confirmed',estimate:{addedServices:[{id:'added',status:'authorized'}],payment:{status:'deposit_paid'}}};
const m={exports:{}};
vm.runInNewContext(fs.readFileSync(path.join(base,'[action].js'),'utf8'),{
  module:m,exports:m.exports,process:{env:{ADMIN_TOKEN:'test-only'}},URL,Date,Intl,console,
  require:name=>name==='../booking/_shared' ? {...shared,json:(_,status,body)=>{result={status,body};},readJsonBody:async r=>r.body,getBooking:async id=>{reads++;return id===booking.id ? booking : null;}} :
    name==='./_added-services' ? {handle:async()=>{actions++;return {ok:true};},captureAll:async()=>{captures++;throw Object.assign(new Error('Hold expired'),{statusCode:409});}} :
    name==='../booking/_completion-receipt' ? {sendCompletionReceipt:async()=>{receipts++;}} :
    name.startsWith('.') ? require(path.resolve(base,name)) : require(name)
});
(async()=>{
  const handler=m.exports,response={setHeader(){}},request={query:{action:'add-service'},method:'POST',headers:{host:'example.test'},body:{bookingId:booking.id,operation:'confirm'}};
  await handler(request,response);assert.equal(result.status,401);assert.equal(reads,0);assert.equal(actions,0);
  request.headers['x-admin-token']='test-only';request.headers.origin='https://other.test';
  await handler(request,response);assert.equal(result.status,403);assert.equal(reads,0);
  request.headers.origin='https://example.test';request.method='GET';
  await handler(request,response);assert.equal(result.status,405);assert.equal(reads,0);
  request.method='POST';request.body.bookingId='missing';
  await handler(request,response);assert.equal(result.status,404);assert.equal(actions,0);
  request.body.bookingId=booking.id;await handler(request,response);assert.equal(result.status,200);assert.equal(actions,1);assert.equal(captures,0);
  request.query.action='bookings';request.method='PATCH';request.body={id:booking.id,status:'Completed'};
  await handler(request,response);assert.equal(result.status,409);assert.equal(captures,1);assert.equal(receipts,0);assert.equal(booking.status,'Confirmed');
  console.log('CRM added-service route: admin authentication, same-origin writes, method and booking validation; completion cannot send a paid invoice when the added hold fails.');
})().catch(e=>{console.error(e);process.exitCode=1;});
