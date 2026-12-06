const fs = require('node:fs');
const assert = require('node:assert/strict');
const { PGlite } = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');

(async () => {
  const db = new PGlite();
  try {
    // Only this isolated database uses a controlled clock. Production SQL is
    // executed otherwise unchanged, including all guards and statement triggers.
    await db.exec("create role anon; create role authenticated; create role service_role; create function public.diagnostic_now() returns timestamptz language sql stable as $$ select current_setting('diagnostic.clock')::timestamptz $$; set diagnostic.clock='2030-11-19 07:59:00-05';");
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    const apply = name => db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8').replace(/\bnow\(\)/g,'public.diagnostic_now()'));
    for (const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits']) await apply(name);
    const fixed = {key:'morning',flexible:false,confirmationStatus:'confirmed'};
    const row = (id,day,time,hours,pref=fixed) => ({id,status:'Confirmed',created_at:'2030-11-01T00:00:00Z',schedule:`${day}T${time}:00-05:00`,service:'hourly',service_label:'Test',schedule_label:'',bedrooms_label:'',bathrooms_label:'',sqft:0,client_name:'Calendar fixture',phone:'',email:'',address:'',notes:'',addons:[],estimate:{teamHours:hours,calendarReservationHours:hours+1,arrivalPreference:pref}});
    const insert = b => db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1)',[JSON.stringify(b)]);
    const bookings = async () => (await db.query('select to_jsonb(b) b from bookings b order by id')).rows;
    const slots = async () => (await db.query('select * from booking_calendar_slots order by booking_id,visit_number')).rows;
    const starts = async id => (await db.query('select lower(busy) s from booking_calendar_slots where booking_id=$1 order by visit_number',[id])).rows.map(r=>Date.parse(r.s));
    const anytime=row('legacy-anytime','2030-11-19','08:00',3,{key:'any_day',flexible:true,windowStart:'08:00',windowEnd:'16:30',confirmationStatus:'pending'});
    const morning=row('legacy-fixed','2030-11-19','08:00',2);
    const first=row('tomorrow-first','2030-11-20','08:00',2);
    await insert(anytime); await insert(morning); await insert(first);
    for (const name of ['20261130000000_four_hour_gap_friday_only','20261201000000_sequential_arrival_guard','20261204000000_fridays_closed']) await apply(name);
    const requested=row('tomorrow-second','2030-11-20','14:00',4.25,{...fixed,key:'afternoon'});
    requested.status='New';
    requested.estimate.calendarReservation={state:'creating'};
    requested.estimate.arrivalSequence=[shared.sequenceSnapshot('2030-11-20',requested.schedule,[first])];
    await db.exec('begin'); await insert(requested); await db.exec('rollback');
    await db.exec("set diagnostic.clock='2030-11-19 09:22:33-05'");
    await assert.rejects(insert(requested),/No daily schedule fits/,'Reproduce the real false conflict after the Anytime placeholder passes');
    const before=await bookings(), plansBefore=await slots();
    await apply('20261205000000_scoped_booking_day_plans');
    assert.deepEqual(await bookings(),before,'Migration cannot change customer bookings or payment data');
    assert.deepEqual(await slots(),plansBefore,'Migration preserves existing reserved starts');
    await insert(requested);
    assert.deepEqual((await slots()).filter(r=>r.booking_id.startsWith('legacy-')),plansBefore.filter(r=>r.booking_id.startsWith('legacy-')),'Unrelated dates are untouched');
    await assert.rejects(insert({...requested,id:'competing-checkout'}),/checkout is reserving|sequence changed/);
    await db.exec("update bookings set status='Confirmed' where id='tomorrow-second'");
    await assert.rejects(insert(row('too-soon','2030-11-20','13:59',1)),/No daily schedule|cannot fit/);
    assert.deepEqual(await starts('tomorrow-second'),[Date.parse(requested.schedule)]);
    await db.exec("update bookings set notes='Internal note',estimate=estimate||'{\"payment\":{\"state\":\"paid\"}}'::jsonb where id='tomorrow-first'");
    await db.exec("update bookings set status='Completed' where id='tomorrow-first'");
    const reserved=await starts('legacy-anytime');
    assert.deepEqual(reserved,[Date.parse('2030-11-19T13:00:00-05:00')]);
    await db.exec("update bookings set notes='Still awaiting exact arrival' where id='legacy-anytime'");
    await db.exec("update bookings set status='Completed' where id='legacy-fixed'");
    await db.exec("update bookings set status='In progress' where id='legacy-anytime'");
    assert.deepEqual(await starts('legacy-anytime'),reserved,'Same-day CRM updates retain the planned start instead of fixing the 8 AM placeholder');
    await db.exec("set diagnostic.clock='2030-11-19 15:30:00-05'; update bookings set status='Completed' where id='legacy-anytime'");
    assert.deepEqual(await starts('legacy-anytime'),reserved,'Keep the actual reservation after the provisional busy period expires');
    await assert.rejects(insert(row('overlap-past-placeholder','2030-11-19','16:00',1)),/No daily schedule/);

    // Both old and new dates are planned atomically, including bulk updates.
    await insert(row('swap-a','2030-11-25','08:00',1));
    await insert(row('swap-b','2030-11-26','08:00',1));
    await db.exec("update bookings set schedule=case id when 'swap-a' then '2030-11-26T08:00:00-05:00' else '2030-11-25T08:00:00-05:00' end where id in ('swap-a','swap-b')");
    assert.deepEqual(await starts('swap-a'),[Date.parse('2030-11-26T08:00:00-05:00')]);
    assert.deepEqual(await starts('swap-b'),[Date.parse('2030-11-25T08:00:00-05:00')]);
    await assert.rejects(db.exec("update bookings set schedule='2030-11-26T08:00:00-05:00' where id='swap-b'"),/No daily schedule/);
    assert.deepEqual(await starts('swap-b'),[Date.parse('2030-11-25T08:00:00-05:00')],'Failed reschedule restores the previous reservation');
    await db.exec("update bookings set status='Cancelled' where id='swap-a'");
    assert.deepEqual(await starts('swap-a'),[]);
    const pair=row('two-visits','2030-11-27','08:00',2);
    pair.estimate.secondVisitSchedule='2030-11-28T08:00:00-05:00';
    await insert(pair);
    assert.equal((await starts('two-visits')).length,2);
    await assert.rejects(insert(row('second-visit-overlap','2030-11-28','08:00',1)),/No daily schedule/);
    await db.exec("delete from bookings where id='two-visits'");
    assert.deepEqual(await starts('two-visits'),[]);
    await insert(row('released-second-date','2030-11-28','08:00',1));
    await assert.rejects(insert(row('friday','2030-11-22','08:00',1)),/closed on Fridays/);
    await assert.rejects(insert(row('closing-time','2030-11-23','19:00',1)),/fit within 8 AM/);
    // A duration extension still cannot consume another customer's appointment.
    await assert.rejects(db.exec("update bookings set estimate=jsonb_set(estimate,'{calendarReservationHours}','4') where id='tomorrow-first'"),/No daily schedule/);
    await db.exec("delete from bookings where id='tomorrow-second'");
    const snapshot=shared.sequenceSnapshot('2030-11-20',requested.schedule,[first]);
    const races=await Promise.allSettled(['race-a','race-b'].map(id=>insert({...requested,id,estimate:{...requested.estimate,arrivalSequence:[snapshot]}})));
    assert.equal(races.filter(r=>r.status==='fulfilled').length,1,'Only one checkout can reserve the available time');
    await db.exec('select public.iman_rebuild_day_plans()');
    assert.equal((await db.query("select has_function_privilege('anon','iman_rebuild_day_plans_for_dates(date[])','execute') allowed")).rows[0].allowed,false);
    assert.equal((await db.query('select iman_booking_scoped_calendar_version() v')).rows[0].v,1);
    const visible=shared.applyCustomerArrivalSchedulePolicy(shared.availableSlotsForDate({teamHours:4.25},'2030-11-20',[first]),'2030-11-20',[first]);
    assert.deepEqual(visible.map(s=>s.time),['14:00']);
    assert(visible.every(s=>s.anytimeEligible===false),'Anytime stays hidden for new bookings');
    console.log('Scoped calendar: reproduced false conflict; verified affected dates only, stable legacy reservations, CRM completion, reschedules, both visits, cancellation, gaps, closing time, Friday closure, and racing checkouts.');
  } finally { await db.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
