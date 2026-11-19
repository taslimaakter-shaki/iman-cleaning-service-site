const assert=require('node:assert/strict');
const fs=require('node:fs');
const {PGlite}=require('@electric-sql/pglite');
const {invoiceAmounts,buildCombinedInvoicePdf,buildCombinedInvoiceEmail}=require('../api/booking/_combined-invoice');
(async()=>{
  const pg=new PGlite();
  await pg.exec('create role anon; create role authenticated; create role service_role; create table bookings(id text primary key,status text,estimate jsonb,client_name text,email text,phone text);');
  for(const file of ['20260911_additional_work_approvals.sql','20261107_additional_work_team_clock.sql','20261107191000_additional_work_completion_invoice.sql','20261119000000_staff_additional_work.sql','20261119010000_combined_paid_invoice.sql'])await pg.exec(fs.readFileSync('supabase/migrations/'+file,'utf8'));
  const call=async(name,args)=>(await pg.query(`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args)).rows[0].result;
  const booking={id:'MOCK-COMBINED',status:'Completed',client_name:'Camilla Example',email:'example@example.invalid',service_label:'Deep Cleaning',estimate:{subtotal:578.65,tax:51.35,total:630,payment:{status:'paid',paymentType:'deposit_25',totalCents:63000,depositCents:15750,paidCents:63000,remainingCents:0,remaining:{amountCents:47250}}}};
  const insert=async b=>pg.query('insert into bookings(id,status,estimate,client_name,email) values($1,$2,$3,$4,$5)',[b.id,b.status,b.estimate,b.client_name,b.email]);
  await insert(booking);
  await call('iman_completion_invoice_plan',[booking.id]);
  let claimed=await call('iman_completion_invoice_claim',[booking.id,false]);assert.equal(claimed.claimed,false);assert.equal(claimed.receipt.status,'awaiting_additional_work');
  const input={total_minutes:120,team_members:2,hourly_rate_cents:8000,stripe_customer_id:'cus_test',payment_method_id:'pm_test',card_brand:'visa',card_last4:'4242'};
  let order=await call('iman_additional_work_prepare_staff',[booking.id,input]);
  await assert.rejects(call('iman_completion_invoice_claim',[booking.id,true]),/Discard/);
  await call('iman_additional_work_approve_staff',[booking.id,order.id,order.revision,'staff approved']);
  await assert.rejects(call('iman_completion_invoice_claim',[booking.id,true]),/Discard/);
  await pg.query("update iman_additional_work_orders set status='paid',paid_at=now(),payment_intent_id='pi_test' where id=$1",[order.id]);
  const notice=(await pg.query("select * from iman_additional_work_notifications where order_id=$1 and channel='email'",[order.id])).rows[0];
  assert.equal(notice.snapshot.invoice_booking.estimate.payment.paidCents,63000);assert.equal(notice.snapshot.invoice_orders.length,1);
  const model=invoiceAmounts({...notice.snapshot.invoice_booking,service_label:'Deep Cleaning'},notice.snapshot.invoice_orders);
  assert.equal(model.total,79000);assert.equal(model.tax,6439);assert.equal(model.additions[0].tax,1304);
  assert.throws(()=>invoiceAmounts(booking,[{...notice.snapshot.invoice_orders[0],status:'processing'}]),/confirmed/);
  assert.throws(()=>invoiceAmounts(booking,[...notice.snapshot.invoice_orders,...notice.snapshot.invoice_orders]),/Duplicate/);
  assert.throws(()=>invoiceAmounts({...booking,estimate:{...booking.estimate,payment:{...booking.estimate.payment,paidCents:15750}}},notice.snapshot.invoice_orders),/paid in full/);
  const pdf=await buildCombinedInvoicePdf({booking,orders:notice.snapshot.invoice_orders});assert.equal(pdf.subarray(0,4).toString(),'%PDF');
  const email=buildCombinedInvoiceEmail(booking,pdf,order.id);assert.equal(email.subject,'Your final paid invoice');assert.match(email.text,/Hi Camilla,/);assert.match(email.text,/Your payment for the additional work has also been processed/);assert.match(Buffer.from(email.raw,'base64url').toString(),/application\/pdf/);
  assert.doesNotMatch(email.text,/additional work.*complete\./);
  // Exercise the notification dispatcher without sending email or texts.
  const vm=require('node:vm'),path=require('node:path');let combinedCalls=0,smsCalls=0;
  const moduleMock={exports:{}};
  vm.runInNewContext(fs.readFileSync('api/booking/_additional-notifications.js','utf8'),{module:moduleMock,Buffer,process:{env:{}},require:name=>
    name==='./_combined-invoice'?{sendCombinedInvoice:async n=>{combinedCalls++;assert.equal(n.order_id,notice.order_id);return {status:'sent'};}}:
    name==='./_notifications'?{sendCustomerSms:async(phone,text)=>{smsCalls++;assert.match(text,/charged \$160.00 for 2 work hours/);return {status:'sent'};}}:
    require(path.resolve('api/booking',name))});
  await moduleMock.exports.send(notice,'paid');assert.equal(combinedCalls,1);assert.equal(smsCalls,0);
  await moduleMock.exports.send({...notice,channel:'sms'},'paid');assert.equal(combinedCalls,1);assert.equal(smsCalls,1);
  if(process.env.COMBINED_INVOICE_PREVIEW)fs.writeFileSync(process.env.COMBINED_INVOICE_PREVIEW,pdf);
  // Repeated completion cannot claim a second invoice for a staff order.
  await pg.query("update iman_additional_work_orders set time_tracking=$2 where id=$1",[order.id,{entries:[{clockInAt:'2026-11-19T10:00:00Z',clockOutAt:'2026-11-19T11:00:00Z',seconds:3600}]}]);
  let done=await call('iman_additional_work_complete',[booking.id,order.id]);assert.equal(done.completion_invoice_status,'skipped');assert.equal(done.completionTransitionApplied,true);
  done=await call('iman_additional_work_complete',[booking.id,order.id]);assert.equal(done.completionTransitionApplied,false);
  // Frozen invoice 1 cannot include a subsequent paid order or changed booking details.
  const second=await call('iman_additional_work_prepare_staff',[booking.id,{...input,total_minutes:60,previous_id:order.id}]);
  await call('iman_additional_work_approve_staff',[booking.id,second.id,second.revision,'staff approved']);
  await pg.query("update iman_additional_work_orders set status='paid',paid_at=now() where id=$1",[second.id]);
  const notices=(await pg.query("select * from iman_additional_work_notifications where channel='email' order by snapshot->>'created_at'")).rows;
  assert.equal(notices[0].snapshot.invoice_orders.length,1);assert.equal(notices[1].snapshot.invoice_orders.length,2);assert.equal(invoiceAmounts(booking,notices[1].snapshot.invoice_orders).total,87000);
  // Abandoned draft -> exactly one original invoice claim; no extra charge.
  const abandoned={...booking,id:'ABANDONED'};await insert(abandoned);await call('iman_completion_invoice_plan',[abandoned.id]);
  const draft=await call('iman_additional_work_prepare_staff',[abandoned.id,input]);
  await pg.query("update iman_additional_work_orders set status='canceled' where id=$1",[draft.id]);
  const claims=await Promise.all([call('iman_completion_invoice_claim',[abandoned.id,true]),call('iman_completion_invoice_claim',[abandoned.id,true])]);assert.equal(claims.filter(c=>c.claimed).length,1);
  const token=claims.find(c=>c.claimed).receipt.claim;
  await call('iman_completion_invoice_finish',[abandoned.id,token,{status:'sent',emailMessageId:'mock'}]);
  claimed=await call('iman_completion_invoice_claim',[abandoned.id,false]);assert.equal(claimed.receipt.status,'already_sent');
  // Unpaid bookings never send a paid invoice; uncertain deliveries do not retry.
  await insert({...booking,id:'UNPAID',estimate:{...booking.estimate,payment:{...booking.estimate.payment,paidCents:100}}});
  await assert.rejects(call('iman_completion_invoice_claim',['UNPAID',false]),/paid in full/);
  await insert({...booking,id:'UNCERTAIN'});claimed=await call('iman_completion_invoice_claim',['UNCERTAIN',false]);
  await call('iman_completion_invoice_finish',['UNCERTAIN',claimed.receipt.claim,{status:'uncertain'}]);
  assert.equal((await call('iman_completion_invoice_claim',['UNCERTAIN',false])).claimed,false);
  await pg.close();console.log('Combined invoices: SQL holds/claims, abandon guard, immutable paid snapshots, per-charge tax rounding, multiple orders, completion and approved email passed.');
})().catch(e=>{console.error(e);process.exitCode=1;});
