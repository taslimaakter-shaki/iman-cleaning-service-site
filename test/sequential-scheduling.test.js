const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');
const {newBookingArrivalSlots} = require('../api/booking/_arrival-preference');
const date='2030-11-19', iso=(time,day=date)=>shared.toZonedIso(day,time);
const row=(id,time='08:00',hours=2,extra={},day=date)=>({id,status:'Confirmed',created_at:new Date().toISOString(),schedule:iso(time,day),
 service:'hourly',service_label:'Test',schedule_label:'',bedrooms_label:'',bathrooms_label:'',sqft:0,client_name:'Test',email:'',phone:'',address:'',notes:'',addons:[],
 estimate:{teamHours:hours,calendarReservationHours:hours+1,...extra}});
const offered=(day,records=[],hours=2,minimum=0)=>shared.applyCustomerArrivalSchedulePolicy(
 shared.availableSlotsForDate({teamHours:hours},day,records,minimum),day,records,minimum);
for(const day of ['2030-11-18','2030-11-19','2030-11-20','2030-11-21','2030-11-22','2030-11-23','2030-11-24']){
 const first=row('first','08:00',2,{},day), friday=day==='2030-11-22';
 assert.deepEqual(offered(day).map(s=>s.time),friday?[]:['08:00']);
 assert.deepEqual(offered(day,[first]).map(s=>s.time),friday?[]:['14:00']);
 assert.equal(offered(day,[{...first,status:'New',estimate:{...first.estimate,calendarReservation:{state:'open'}}}]).length,0);
 for(const state of ['draft','released'])assert.deepEqual(offered(day,[{...first,status:'New',estimate:{...first.estimate,calendarReservation:{state}}}]).map(s=>s.time),friday?[]:['08:00']);
 assert.deepEqual(offered(day,[{...first,status:'Cancelled'}]).map(s=>s.time),friday?[]:['08:00']);
}
for(const [hours,time,nextHours] of [[2,'14:00',2],[4,'16:00',2],[6,'18:00',1],[2.25,'14:15',2],[2.23,'14:14',2]]){
 assert.deepEqual(offered(date,[row('first','08:00',hours)],nextHours).map(s=>s.time),[time]);
}
assert.equal(offered(date,[row('first','08:00',6)],2).length,0,'Service plus buffer must finish by 8:30 PM');
assert.equal(offered(date,[],2,Date.parse(iso('08:01'))).length,0,'No later empty-day slot after the notice cutoff');
const external=(id,time,hours,day=date)=>({...row(id,time,hours,{},day),source:'google-calendar',estimate:{teamHours:hours}});
assert.deepEqual(offered(date,[external('block','08:00',2)]).map(s=>s.time),['13:00']);
assert.deepEqual(offered(date,[external('later-block','18:00',1)]).map(s=>s.time),['08:00']);
assert.equal(offered('2030-11-22',[external('friday-block','08:00',1,'2030-11-22')]).length,0);
const original=row('existing','10:00',2), unchanged=JSON.stringify(original);
assert.deepEqual(offered(date,[original]).map(s=>s.time),['16:00']);
assert.equal(JSON.stringify(original),unchanged);
const snapshot=offered(date,[row('first')])[0].sequenceSnapshot;
assert.equal(snapshot.start,Date.parse(iso('14:00')));
assert.equal(snapshot.predecessors[0].id,'first');
assert(!('sequenceSnapshot' in newBookingArrivalSlots(offered(date,[row('first')]))[0]),'Internal booking IDs do not appear in public availability');

(async()=>{
 const response = { setHeader() {} }, approvalModule = { exports: {} };
 require('node:vm').runInNewContext(fs.readFileSync('api/quote/_resolve-approval.js','utf8'), {
  module: approvalModule, require: name => {
   if(name === './_shared')return { json: (res,status,body) => Object.assign(res,{status,body}) };
   if(name === './_short-approval')return { resolveShortApproval: async()=>({laborHours:4,cleanerCount:2}) };
   if(name === '../booking/_shared')return { availableSlotsForPackage: async()=>offered(date,[row('first')]) };
   if(name === '../booking/_arrival-preference')return {newBookingArrivalSlots};
   throw new Error('Unexpected dependency: '+name);
  }
 });
 await approvalModule.exports({method:'GET',query:{code:'test'}},response);
 assert.equal(response.status,200);
 assert.equal(response.body.slots[0].time,'14:00');
 assert(!JSON.stringify(response.body).includes('predecessors'),'Public saved quotes do not expose sequence evidence');
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role;');
  await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
  for(const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits','20261130000000_four_hour_gap_friday_only'])await db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'));
  const insert=b=>db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1) returning *',[JSON.stringify(b)]);
  await insert(row('first'));
  const before=(await db.query('select to_jsonb(b) b from bookings b')).rows;
  await db.exec(fs.readFileSync('supabase/migrations/20261201000000_sequential_arrival_guard.sql','utf8'));
  assert.deepEqual((await db.query('select to_jsonb(b) b from bookings b')).rows,before);
  const next=row('second','14:00',2,{arrivalSequence:[snapshot],calendarReservation:{state:'creating'}});next.status='New';
  const race=await Promise.allSettled([insert(next),insert({...next,id:'competitor'})]);
  assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
  assert.match(race.find(r=>r.status==='rejected').reason.message,/checkout is reserving|sequence changed/);
  await db.exec("update bookings set status='Confirmed' where id='second'");
  await db.exec("update bookings set status='Completed' where id='first'");
  await db.exec("delete from bookings where id='second'");
  await db.exec("update bookings set status='Cancelled' where id='first'");
  await assert.rejects(insert(next),/sequence changed/,'A stale afternoon offer cannot book after its predecessor is cancelled');
  const start=row('replacement','08:00',2,{arrivalSequence:[shared.sequenceSnapshot(date,iso('08:00'),[])]});
  await insert(start);
  await db.exec("update bookings set notes='Keep customer terms' where id='replacement'");
  await db.exec('delete from bookings where id is not null');
  const secondDay='2030-11-20';
  const pair=row('pair','08:00',2,{secondVisitSchedule:iso('08:00',secondDay),arrivalPreference:{key:'morning',flexible:false},
   arrivalSequence:[shared.sequenceSnapshot(date,iso('08:00'),[]),shared.sequenceSnapshot(secondDay,iso('08:00',secondDay),[])]});
  await insert(row('second-day-booking','08:00',2,{},secondDay));
  await assert.rejects(insert(pair),/sequence changed/);
  assert.equal((await db.query("select count(*)::int n from bookings where id='pair'")).rows[0].n,0,'Both dates roll back together');
  await db.exec("delete from bookings where id='second-day-booking'");await insert(pair);
  assert.equal((await db.query("select count(*)::int n from booking_calendar_slots where booking_id='pair'")).rows[0].n,2);
  assert.equal((await db.query("select has_function_privilege('anon','iman_booking_sequence_policy_version()','execute') allowed")).rows[0].allowed,false);
  assert.equal((await db.query('select iman_booking_sequence_policy_version() v')).rows[0].v,1);
  console.log('Sequential scheduling: open-day 8 AM, Fridays closed, exact four-hour boundary, closing buffer, holds/releases, external blocks, unchanged appointments, atomic races and stale offers passed.');
 }finally{await db.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
