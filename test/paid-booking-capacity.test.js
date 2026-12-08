const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');

(async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    const apply = name => db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'));
    for (const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits','20261101_payment_submission_guard','20261130000000_four_hour_gap_friday_only','20261201000000_sequential_arrival_guard','20261204000000_fridays_closed','20261205000000_scoped_booking_day_plans']) await apply(name);
    const row = (id, day, time='08:00', status='New', extra={}) => ({id,status,created_at:new Date().toISOString(),schedule:shared.toZonedIso(day,time),service:'hourly',service_label:'Hourly Cleaning',schedule_label:'',bedrooms_label:'',bathrooms_label:'',sqft:0,client_name:'Test',phone:'',email:'',address:'',notes:'',addons:[],estimate:{teamHours:2,calendarReservationHours:3,arrivalPreference:{key:'morning',flexible:false,confirmationStatus:'confirmed'},...extra}});
    const insert = b => db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1)',[JSON.stringify(b)]);
    const records = async () => (await db.query('select to_jsonb(b) b from bookings b order by id')).rows;
    const slots = async () => (await db.query('select * from booking_calendar_slots order by booking_id,visit_number')).rows;
    const first = row('first','2030-11-20','08:00','Confirmed');
    await insert(first);
    await insert(row('old-open-checkout','2030-11-20','14:00','New',{calendarReservation:{state:'open',expiresAt:'2030-11-19T10:00:00Z'}}));
    const before = await records(), confirmedBefore = (await slots()).filter(s=>s.booking_id==='first');
    assert.equal((await slots()).length,2,'Old policy reserved an unpaid checkout');
    await apply('20261205010000_paid_booking_capacity');
    assert.deepEqual(await records(),before,'Migration preserves customer and payment data');
    assert.deepEqual(await slots(),confirmedBefore,'Remove only unpaid calendar slots, preserving confirmed starts');

    const attempts=[];
    for (const state of ['', 'draft','creating','open','processing','requires_action','released']) {
      const b=row('attempt-'+(state||'legacy'),'2030-11-20','14:00','New',{calendarReservation:{state},arrivalSequence:[shared.sequenceSnapshot('2030-11-20',shared.toZonedIso('2030-11-20','14:00'),[first])]});
      await insert(b); attempts.push(b);
      assert.equal(shared.activeBooking(b),false);
      assert.equal((await db.query('select iman_booking_busy_period(b) busy from bookings b where id=$1',[b.id])).rows[0].busy,null,'No instant of prepayment capacity');
      assert.deepEqual(await slots(),confirmedBefore);
    }
    const active = [first,...attempts].filter(b=>shared.activeBooking(b));
    const offered = shared.applyCustomerArrivalSchedulePolicy(shared.availableSlotsForDate({teamHours:2},'2030-11-20',active),'2030-11-20',[first,...attempts]);
    assert.deepEqual(offered.map(s=>s.time),['14:00']);
    assert(offered.every(s=>s.anytimeEligible===false));
    const race=await Promise.allSettled(['attempt-creating','attempt-open'].map(id=>db.query("update bookings set status='Confirmed' where id=$1",[id])));
    assert.equal(race.filter(r=>r.status==='fulfilled').length,1,'Only one successful payment can acquire the appointment');
    assert.equal((await slots()).length,2);
    await assert.rejects(insert(row('too-close','2030-11-20','13:59','Confirmed')),/No daily schedule|cannot fit/);
    await db.exec("update bookings set status='Completed' where id='first'");
    assert.equal((await slots()).length,2,'Completion preserves occupied time');

    // Both dates stay available before payment and are confirmed atomically.
    const pair=row('pair','2030-11-25','08:00','New',{secondVisitSchedule:shared.toZonedIso('2030-11-26','08:00'),calendarReservation:{state:'creating'},arrivalSequence:['2030-11-25','2030-11-26'].map(day=>shared.sequenceSnapshot(day,shared.toZonedIso(day,'08:00'),[]))});
    await insert(pair);
    assert(!(await slots()).some(s=>s.booking_id==='pair'));
    await insert(row('second-day-paid','2030-11-26','08:00','Confirmed'));
    await assert.rejects(db.exec("update bookings set status='Confirmed' where id='pair'"),/sequence changed|No daily schedule/);
    assert(!(await slots()).some(s=>s.booking_id==='pair'),'A failed second date cannot reserve the first date');
    await db.exec("update bookings set status='Cancelled' where id='second-day-paid'");
    await db.exec("update bookings set status='Confirmed' where id='pair'");
    assert.equal((await slots()).filter(s=>s.booking_id==='pair').length,2);
    await db.exec("update bookings set status='Cancelled' where id='pair'");
    assert(!(await slots()).some(s=>s.booking_id==='pair'));
    await insert(row('friday-draft','2030-11-22','08:00','New',{calendarReservation:{state:'open'}}));
    await assert.rejects(db.exec("update bookings set status='Confirmed' where id='friday-draft'"),/closed on Fridays/);
    await assert.rejects(insert(row('too-late','2030-11-23','19:00','Confirmed')),/fit within 8 AM/);
    const moveDay = '2030-11-28';
    const moving = row('crm-reschedule',moveDay,'08:00','Confirmed',{
      arrivalSequence:[shared.sequenceSnapshot(moveDay,shared.toZonedIso(moveDay,'08:00'),[])],
      payment:{paidCents:5463,remainingCents:16387}
    });
    await insert(moving);
    await db.query("update bookings set schedule=$1 where id='crm-reschedule'",[shared.toZonedIso(moveDay,'11:00')]);
    const moved = (await records()).find(({b})=>b.id==='crm-reschedule').b;
    assert.equal(Date.parse(moved.schedule),Date.parse(shared.toZonedIso(moveDay,'11:00')),'Confirmed bookings can be manually moved beyond the public first start');
    assert.deepEqual(moved.estimate.payment,moving.estimate.payment);
    await insert(row('crm-following',moveDay,'17:00','Confirmed'));
    await assert.rejects(db.query("update bookings set schedule=$1 where id='crm-reschedule'",[shared.toZonedIso(moveDay,'11:01')]),/No daily schedule|cannot fit/,'The database still enforces the four-hour gap after a staff reschedule');
    await db.exec('select iman_rebuild_day_plans()');
    assert.equal((await db.query("select count(*)::int n from booking_calendar_slots s join bookings b on b.id=s.booking_id where b.status='New'")).rows[0].n,0);
    assert.equal((await db.query('select iman_booking_paid_calendar_version() v')).rows[0].v,1);
    assert.equal((await db.query("select has_function_privilege('anon','iman_booking_paid_calendar_version()','execute') allowed")).rows[0].allowed,false);
    console.log('Paid calendar: unpaid attempts never reserve either visit; migration preserves data; competing paid confirmations, full gap, Friday closure, closing time and cancellations passed.');
  } finally { await db.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
