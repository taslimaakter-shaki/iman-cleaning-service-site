const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const clone = x => JSON.parse(JSON.stringify(x));
const root = path.join(__dirname, '..');
function load(file, dependencies, extra={}) {
  const module = {exports:{}};
  vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'), {
    module,exports:module.exports,require:name=>name === "./_anytime-policy" ? require("../api/booking/_anytime-policy") : name === "./_arrival-preference" ? require("../api/booking/_arrival-preference") : name.endsWith("/_minimum-total")?require("../api/booking/_minimum-total"):dependencies[name] || (['../booking/_staffing-options','./_staffing-options'].includes(name) ? require('../api/booking/_staffing-options') : require(name)),Buffer,Date,Intl,URLSearchParams,AbortSignal,
    console,process:{env:{SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'test-only',STRIPE_SECRET_KEY:'sk_test_mock',BOOKING_MANAGEMENT_SECRET:'test-only'}},
    fetch:async()=>{throw new Error('Unexpected network call');},...extra
  },{filename:file}); return module.exports;
}
async function googleTests() {
  const events = [], calls = [];
  let outage=false, duplicate=false;
  const google={events:{
    list:async args=>{
      calls.push({action:'list',...args}); assert.equal(args.calendarId,'info@imancleaningservice.com');
      if(outage)throw new Error('Provider unavailable');
      if(args.privateExtendedProperty)return {data:{items:[]}};
      if(args.maxResults===1)return {data:{accessRole:'owner',items:[]}};
      return {data:args.pageToken?{items:events.slice(1)}:{items:events.slice(0,1),nextPageToken:'page-two'}};
    },
    insert:async args=>{calls.push({action:'insert',...args});if(duplicate)throw {code:409};return {data:{id:args.requestBody.id}};},
    patch:async()=>{throw new Error('Unexpected patch');},delete:async()=>{throw new Error('Unexpected delete');}
  }};
  let stored=[];
  const shared=load('api/booking/_shared.js',{
    '../../booking-day': require('../booking-day'),
    '../../booking-conditions': require('../booking-conditions'),
    '../../booking-moving-kitchens': require('../booking-moving-kitchens'),
    'googleapis/build/src/apis/calendar':{calendar:()=>google},
    '../quote/_shared':{getGoogleClients:()=>({auth:{getAccessToken:async()=>({token:'test-token-never-returned'}),getTokenInfo:async()=>({scopes:['https://www.googleapis.com/auth/calendar.events']})}})},
    '../google-calendar/_connection':{calendarAuth:async()=>({getAccessToken:async()=>({token:'test-token-never-returned'}),getTokenInfo:async()=>({scopes:['https://www.googleapis.com/auth/calendar.events']})})},
    './_calendar':{reconcileReservation:async b=>b}
  },{
    process:{env:{SUPABASE_URL:'https://db.test',SUPABASE_SERVICE_ROLE_KEY:'test',GOOGLE_CLIENT_ID:'test',GOOGLE_CLIENT_SECRET:'test',GOOGLE_REFRESH_TOKEN:'test'}},
    fetch:async()=>({ok:true,text:async()=>JSON.stringify(stored)})
  });
  assert.deepEqual(clone(await shared.googleCalendarConnectionStatus()),{connected:true,writable:true,calendarId:'info@imancleaningservice.com'});
  const event=(id,start,end,extra={})=>({id,start:{dateTime:start},end:{dateTime:end},...extra});
  events.push(event('free','2030-09-12T07:00:00-04:00','2030-09-12T22:00:00-04:00',{transparency:'transparent'}));
  events.push(event('busy','2030-09-12T08:00:00-04:00','2030-09-12T17:00:00-04:00'));
  let slots=await shared.availableSlotsForPackage({teamHours:.5},2,new Date('2030-09-10T12:00:00Z'));
  assert.deepEqual(slots.filter(s=>s.date==='2030-09-12').map(s=>s.time).join(','),'', 'Cleaning and buffer cannot fit after the calendar block');
  assert(calls.some(c=>c.pageToken==='page-two'),'All Google pages must be read');
  events[1].extendedProperties={private:{iman_booking_id:'booking-own'}};
  slots=await shared.availableSlotsForPackage({teamHours:9},2,new Date('2030-09-10T12:00:00Z'),'booking-own');
  assert(slots.some(s=>s.date==='2030-09-12'&&s.time==='08:00'),'Own Google mirror does not prevent rescheduling');
  events.length=0;
  events.push(event('early-a', '2030-09-12T08:00:00-04:00', '2030-09-12T09:00:00-04:00'));
  events.push(event('early-b', '2030-09-12T09:00:00-04:00', '2030-09-12T10:00:00-04:00'));
  slots = await shared.availableSlotsForPackage({ teamHours: 2 }, 2, new Date('2030-09-10T12:00:00Z'));
  assert(slots.some(s => s.date === '2030-09-12' && s.time === '13:00' && s.flexibleEligible), 'Back-to-back imported events leave the afternoon bookable');
  await shared.assertScheduleAvailable('2030-09-12T13:00:00-04:00', 3);
  await assert.rejects(shared.assertScheduleAvailable('2030-09-12T11:30:00-04:00', 3), /conflicts|next available appointment/);
  events.length = 0;
  const onDay = time => `2030-09-12T${time}:00-04:00`;
  const protectedStarts = async () => (await shared.availableSlotsForPackage({ teamHours: 2 }, 2, new Date('2030-09-10T12:00:00Z')))
    .filter(slot => slot.date === '2030-09-12' && slot.flexibleEligible).map(slot => slot.time);
  events.push(event('one-block', onDay('08:00'), onDay('11:00')));
  const afterMorning = await protectedStarts();
  assert.deepEqual(Array.from(afterMorning), ['14:00']);
  assert(afterMorning.includes('14:00'));
  stored = [{ id: 'confirmed', status: 'Confirmed', schedule: onDay('08:00'), estimate: { teamHours: 1, calendarReservationHours: 2 } }];
  for (const start of ['10:00', '09:30']) {
    events.splice(0, events.length, event('separate', onDay(start), onDay('11:00')));
    assert.deepEqual(await protectedStarts(), afterMorning, 'Fixed booking and adjacent or overlapping event occupy the same morning');
    await shared.assertScheduleAvailable(onDay('14:00'), 3);
    await assert.rejects(shared.assertScheduleAvailable(onDay('13:59'), 3), /conflicts|next available appointment/);
  }
  stored = [];
  events.length = 0;
  stored = ['creating','open','processing','requires_action',''].map(state => ({id:'unpaid-'+state,status:'New',schedule:onDay('08:00'),created_at:new Date().toISOString(),estimate:{teamHours:2,calendarReservationHours:3,calendarReservation:{state}}}));
  assert.deepEqual(Array.from(await protectedStarts()),['08:00'],'Public availability stays open throughout unpaid checkout and bank verification');
  await shared.assertScheduleAvailable(onDay('08:00'),3);
  stored = [{ id: 'crm-move', status: 'Cleaner assigned', schedule: onDay('08:00'), estimate: { teamHours: 1.5, calendarReservationHours: 2.5 } }];
  const staffReschedule = { requireSequentialStart: false };
  await assert.rejects(shared.assertScheduleAvailable(onDay('11:00'),2.5,'crm-move'), /next available appointment/, 'Public booking still requires the sequential start');
  await shared.assertScheduleAvailable(onDay('11:00'),2.5,'crm-move',staffReschedule);
  await assert.rejects(shared.assertScheduleAvailable('2030-09-13T11:00:00-04:00',2.5,'crm-move',staffReschedule), /closed on Fridays/);
  await assert.rejects(shared.assertScheduleAvailable(onDay('19:00'),2.5,'crm-move',staffReschedule), /conflicts/, 'Staff rescheduling still enforces closing time');
  await assert.rejects(shared.assertScheduleAvailable('2020-09-12T11:00:00-04:00',2.5,'crm-move',staffReschedule), /future start/);
  events.push(event('busy-at-eleven',onDay('11:00'),onDay('12:00')));
  await assert.rejects(shared.assertScheduleAvailable(onDay('11:00'),2.5,'crm-move',staffReschedule), /conflicts/, 'Calendar blocks still protect staff reschedules');
  events.length = 0;
  stored.push({ id: 'another-booking', status: 'Confirmed', schedule: onDay('08:00'), estimate: { teamHours: 1.5, calendarReservationHours: 2.5 } });
  await assert.rejects(shared.assertScheduleAvailable(onDay('13:00'),2.5,'crm-move',staffReschedule), /conflicts/, 'Four hours after the other cleaning remain protected');
  await shared.assertScheduleAvailable(onDay('13:30'),2.5,'crm-move',staffReschedule);
  outage = true;
  await assert.rejects(shared.assertScheduleAvailable(onDay('13:30'),2.5,'crm-move',staffReschedule), /could not be verified/);
  outage = false;
  stored = [];
  for (const block of [
    { id: 'vacation', start: { date: '2026-11-07' }, end: { date: '2026-11-16' } },
    event('vacation-across-dst', '2026-10-31T00:00:00-04:00', '2026-11-09T00:00:00-05:00')
  ]) {
    events.push(block);
    slots = await shared.availableSlotsForPackage({ teamHours: 2 }, 20, new Date('2026-10-31T12:00:00Z'));
    assert(slots.some(s => s.date === '2026-11-19' && s.time === '08:00'), 'A long imported event must not stop unrelated quotes');
    assert(!slots.some(s => s.date === '2026-11-07'), 'The imported event still blocks overlapping dates');
    events.length = 0;
  }
  events.push(event('long-checkout-block', '2030-11-07T11:30:00-05:00', '2030-11-16T11:30:00-05:00'));
  await shared.assertScheduleAvailable('2030-11-20T08:00:00-05:00', 3);
  await assert.rejects(shared.assertScheduleAvailable('2030-11-10T08:00:00-05:00', 3), /conflicts|next available appointment/);
  await assert.rejects(shared.assertScheduleAvailable('2030-11-16T13:00:00-05:00', 3), /conflicts|next available appointment/);
  await shared.assertScheduleAvailable('2030-11-16T14:30:00-05:00', 3);
  events.length = 0;
  for (const extra of [{ transparency: 'transparent' }, { status: 'cancelled' }]) {
    events.push(event('ignored-long-block', '2030-11-07T00:00:00-05:00', '2030-12-07T00:00:00-05:00', extra));
    await shared.assertScheduleAvailable('2030-11-20T08:00:00-05:00', 3);
    events.length = 0;
  }
  stored=[{id:'long',status:'Confirmed',schedule:'2030-09-12T08:00:00-04:00',estimate:{manHours:6,teamHours:3,calendarReservationHours:4,arrivalPreference:{key:'any_day',flexible:true,windowStart:'08:00',windowEnd:'16:30'}}}];
  slots=await shared.availableSlotsForPackage({teamHours:1},2,new Date('2030-09-10T12:00:00Z'));
  assert(slots.some(s=>s.date==='2030-09-12'&&s.time==='15:00'&&s.arrivalOptions.includes('afternoon')));
  assert(slots.filter(s=>s.date==='2030-09-12').every(s=>s.anytimeEligible===false));
  assert(slots.filter(s=>s.date==='2030-09-11').every(s=>s.anytimeEligible===false));
  slots=await shared.availableSlotsForPackage({teamHours:1},2,new Date('2030-09-10T12:00:00Z'),'long');
  assert(slots.every(s=>s.anytimeEligible===false),'Rescheduling offers fixed starts and excludes the current booking itself');
  stored = [
    {id:'legacy-first',status:'Confirmed',calendar_policy_version:1,schedule:onDay('08:00'),estimate:{calendarReservationHours:2}},
    {id:'legacy-second',status:'Confirmed',calendar_policy_version:1,schedule:onDay('12:00'),estimate:{calendarReservationHours:2,arrivalPreference:{flexible:true,windowStart:'08:00',windowEnd:'18:30'}}}
  ];
  await shared.assertScheduleAvailable(onDay('12:00'),2,'legacy-second');
  await assert.rejects(shared.assertScheduleAvailable(onDay('12:00'),2),/conflicts|next available appointment/);
  stored = [{id:'legacy-friday',status:'Confirmed',calendar_policy_version:1,schedule:'2030-09-13T15:00:00-04:00',estimate:{calendarReservationHours:2,arrivalPreference:{flexible:true,windowStart:'08:00',windowEnd:'18:30'}}}];
  await shared.assertScheduleAvailable('2030-09-13T14:00:00-04:00',2,'legacy-friday');
  await assert.rejects(shared.assertScheduleAvailable('2030-09-13T08:00:00-04:00',2),/Friday/);
  stored=[];
  await assert.rejects(shared.assertScheduleAvailable('2030-09-13T08:00:00-04:00',2),/closed on Fridays/);
  await assert.rejects(shared.assertScheduleAvailable('2030-09-13T14:00:00-04:00',2),/closed on Fridays/);
  outage=true;await assert.rejects(shared.assertScheduleAvailable('2030-09-12T08:00:00-04:00',2),/could not be verified/);outage=false;
  const booking={id:'booking-own',schedule:'2030-09-12T08:00:00-04:00',estimate:{teamHours:9},client_name:'Test',email:''};
  const first=await shared.updateBookingGoogleCalendar(booking);
  const inserted=calls.find(c=>c.action==='insert');
  assert.equal(inserted.requestBody.end.dateTime,'2030-09-12T21:00:00.000Z');
  assert.equal(inserted.calendarId,'info@imancleaningservice.com');
  duplicate=true;const retry=await shared.updateBookingGoogleCalendar(booking);
  assert.equal(first.eventId,retry.eventId);assert.equal(retry.status,'already_exists');
  duplicate=false;calls.length=0;
  await shared.syncBookingToGoogleCalendar({...booking,id:'existing-before-activation',email:'customer@example.test'},{notifyCustomer:false});
  const silent=calls.find(c=>c.action==='insert');
  assert.equal(silent.sendUpdates,'none');assert.equal(silent.requestBody.attendees.length,0);
  assert.equal(silent.requestBody.start.dateTime,'2030-09-12T12:00:00.000Z');
  assert.equal(silent.requestBody.end.dateTime,'2030-09-12T21:00:00.000Z');
  calls.length=0;
  const split={...booking,estimate:{teamHours:3,calendarReservationHours:4,secondVisitSchedule:'2030-09-13T08:00:00-04:00'}};
  await shared.syncBookingToGoogleCalendar(split,{notifyCustomer:false});
  const mirrors=calls.filter(call=>call.action==='insert').map(call=>call.requestBody);
  assert.deepEqual(mirrors.map(event=>event.start.dateTime),['2030-09-12T12:00:00.000Z','2030-09-13T12:00:00.000Z']);
  assert.notEqual(mirrors[0].id,mirrors[1].id);
  stored=[{...split,status:'Confirmed'}];
  await assert.rejects(shared.assertScheduleAvailable(split.estimate.secondVisitSchedule,2),/closed on Fridays/);
  await shared.assertScheduleAvailable(split.estimate.secondVisitSchedule,2,split.id);
}
async function rescheduleTests() {
  const original={id:'BK-1',status:'Confirmed',email:'test@example.test',phone:'',schedule:'2030-09-12T08:00:00-04:00',estimate:{teamHours:9,subtotal:661.31,tax:58.69,total:720,payment:{paidCents:18000}}};
  const calls=[];
  const shared={cleanText:x=>String(x||''),getBooking:async()=>clone(original),readJsonBody:async req=>req.body,json:(r,s,b)=>Object.assign(r,{status:s,body:b}),
    availableSlotsForPackage:async(pkg,days,now,exclude)=>{assert.equal(exclude,original.id);assert.equal(pkg.teamHours,9);return [{value:'2030-09-13T08:00:00-04:00',date:'2030-09-13',time:'08:00',flexibleEligible:true,label:'September 13 at 8 AM'}];}
  };
  const handler=load('api/booking/_manage.js',{
    './_shared':shared,
    './_reschedule-pricing':require('../api/booking/_reschedule-pricing'),
    './_reschedule-notifications':{notifyOwner:async()=>{calls.push('team-alert');return {}; }},
    './_rescheduling':{recordOwnerNotification:async()=>{},VERSION:'test', POLICY:'test', terms:()=>({feeCents:0,count:0,state:{}}), cancellationProtection:()=>({locked:false}), requestChange:async(booking,body,slot)=>{calls.push('request');assert.equal(slot.value,body.schedule);return {...booking,estimate:{...booking.estimate,rescheduling:{request:{feeCents:0,id:"test"}}}};}},
    './_notifications':{formatAppointment:x=>x},
    './_payments':{cancellationPaymentAmounts:()=>({lessThan48Hours:false,paidCents:18000,retainedCents:0,refundCents:18000})},
    './_arrival-preference':{arrivalWindowLabel:()=>'',slotMatchesArrivalPreference:()=>true},
    '../_form-notifications':{trySendFormSubmissionNotification:async()=>{calls.push('team-alert');}}
  });
  const token=handler.createBookingManagementToken({bookingId:original.id,email:original.email});
  const res={};await handler({method:'POST',body:{action:'reschedule',token,schedule:'2030-09-13T08:00:00-04:00'}},res);
  assert.equal(res.status,200);assert.equal(res.body.booking.schedule,original.schedule);assert.deepEqual(calls,['request','team-alert']);
  assert.match(res.body.message,/original appointment remains confirmed/);
  const unavailable={};await handler({method:'POST',body:{action:'reschedule',token,schedule:'2030-09-14T08:00:00-04:00'}},unavailable);
  assert.equal(unavailable.status,409);
  const get={};await handler({method:'GET',query:{token}},get);assert.equal(get.status,200);
  const choice=get.body.appointmentChoices.find(c=>c.mode==='new' && c.preferenceKey==='any_day');assert(choice);
  const payload={action:'reschedule',token,schedule:choice.value,choiceId:choice.choiceId,quoteId:choice.pricing.id,acceptPrice:true};
  const stale={};await handler({method:'POST',body:{...payload,quoteId:'tampered'}},stale);assert.equal(stale.status,409);
  const noConsent={};await handler({method:'POST',body:{...payload,acceptPrice:false}},noConsent);assert.equal(noConsent.status,409);
  const accepted={};await handler({method:'POST',body:payload},accepted);assert.equal(accepted.status,200);
}
async function paidConfirmationTests() {
  const calls=[];let paid=true,booking={id:'BK-PAID',status:'New',estimate:{teamHours:9}};
  const shared={cleanText:x=>String(x||''),centsToDollars:x=>(x/100).toFixed(2),getGoogleClients:()=>{calls.push('notify');throw new Error('Mock notification outage');}};
  const handler=load('api/quote/_payment-record.js',{
    '../booking/_inspection-policy':require('../api/booking/_inspection-policy'),
    '../../booking-discount-names':require('../booking-discount-names'),
    './_shared':shared,
    '../booking/_shared':{confirmBooking:async()=>{calls.push('confirm');booking.status='Confirmed';return {booking:clone(booking)};},updateBooking:async(id,patch)=>{calls.push('payment-record');booking={...booking,...clone(patch)};return booking;}},
    '../booking/_confirmation-pdf':{},'../booking/_payment-receipt-pdf':{},'../booking/_service-agreement-pdf':{},'../booking/_notifications':{}
  },{fetch:async()=>({ok:true,text:async()=>JSON.stringify({id:'cs_test',payment_status:paid?'paid':'unpaid',amount_total:10000,metadata:{booking_id:'BK-PAID',total_amount_cents:'40000',payment_type:'deposit_25',balance_collection:'automatic_48h_authorization'},payment_intent:{id:'pi_test',payment_method:'pm_test'}})})});
  await assert.rejects(handler.sendPaymentRecordForSessionId({sessionId:'cs_test',siteUrl:'https://example.test'}),/notification outage/);
  assert.deepEqual(calls,['confirm','payment-record','notify']);assert.equal(booking.status,'Confirmed');
  booking.estimate.payment.remaining={status:'authorized',paymentIntentId:'pi_remaining'};
  calls.length=0;await assert.rejects(handler.sendPaymentRecordForSessionId({sessionId:'cs_test',siteUrl:'https://example.test'}),/notification outage/);
  assert.deepEqual(calls,['confirm','notify']);assert.equal(booking.estimate.payment.remaining.status,'authorized');
  paid=false;calls.length=0;await assert.rejects(handler.sendPaymentRecordForSessionId({sessionId:'cs_test',siteUrl:'https://example.test'}),/not marked paid/);assert.equal(calls.length,0);
}
(async()=>{await googleTests();await rescheduleTests();await paidConfirmationTests();console.log('Calendar integration tests passed: business calendar, Google pagination/busy/free, own-event rescheduling, outage protection, duplicate-event prevention, approval-request-before-schedule-change, confirmed-before-notifications. All providers mocked.');})().catch(e=>{console.error(e);process.exitCode=1;});
