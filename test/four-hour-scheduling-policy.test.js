const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');
const { markArrivalOptions } = require('../api/booking/_arrival-preference');
const date = '2030-11-19'; // Tuesday
const iso = (time, day = date) => shared.toZonedIso(day, time);
const row = (id, time = '08:00', hours = 2, extra = {}, day = date) => ({
  id, status: 'Confirmed', created_at: new Date().toISOString(), schedule: iso(time, day),
  service: 'hourly', service_label: 'Hourly Cleaning', schedule_label: '', bedrooms_label: '', bathrooms_label: '',
  sqft: 0, client_name: 'Scheduling Test', phone: '', email: '', address: '', notes: '', addons: [],
  estimate: { teamHours: hours, calendarReservationHours: hours + 1, ...extra }
});
const first = row('first', '08:00', 4);
assert.equal(shared.APPOINTMENT_GAP_HOURS + shared.EXTENSION_HOURS, 4);
assert.equal(shared.planBookingDay(iso('15:59'), 2, [first]), null);
assert(shared.planBookingDay(iso('16:00'), 2, [first]), '8 AM–noon cleaning allows the next job at 4 PM');
assert.equal(shared.planBookingDay(iso('08:00'), 2, [row('later', '12:59')]), null, 'Gap is enforced before as well as after existing jobs');
assert(shared.planBookingDay(iso('08:00'), 2, [row('later', '13:00')]));
const legacy = [row('old-a', '08:00', 1), row('old-b', '12:00', 1)].map(b => ({ ...b, calendar_policy_version: 1 }));
assert(shared.planBookingDay(iso('17:00'), 2, legacy), 'New job gets the full gap after unchanged legacy commitments');
assert.equal(shared.planBookingDay(iso('16:59'), 2, legacy), null);
const flexibleLegacy = legacy.map(b => ({...b, estimate:{...b.estimate, arrivalPreference:{key:'any_day',flexible:true,windowStart:'08:00',windowEnd:'18:30'}}}));
assert(shared.planBookingDay(iso('17:00'), 2, flexibleLegacy));
assert.equal(JSON.stringify(legacy.map(b => b.schedule)), JSON.stringify([iso('08:00'),iso('12:00')]), 'Existing starts are never rewritten');

const source = fs.readFileSync('book-now.js', 'utf8');
const clientCode = source.slice(source.indexOf('  const isEightAmOnlyBookingDate ='), source.indexOf('  const monthKeyForDate ='));
const context = vm.createContext({});
vm.runInContext(clientCode, context);
for (const day of ['2030-11-18','2030-11-19','2030-11-20','2030-11-21','2030-11-22','2030-11-23','2030-11-24']) {
  const friday = day === '2030-11-22';
  const slots = shared.availableSlotsForDate({teamHours:2}, day).map(slot => ({...slot,flexibleEligible:true}));
  const offered = markArrivalOptions(shared.applyCustomerArrivalSchedulePolicy(slots, day));
  assert.equal(shared.isEightAmOnlyBookingDate(day), friday);
  context.slots = offered;
  assert.equal(vm.runInContext(`isEightAmOnlyBookingDate('${day}')`, context), friday);
  const client = JSON.parse(vm.runInContext('JSON.stringify(applyClientArrivalSchedulePolicy(slots))', context));
  assert.deepEqual(client.map(s=>s.time), offered.map(s=>s.time));
  if (friday) {
    assert.deepEqual(offered.map(s=>s.time), ['08:00']);
    assert.equal(offered[0].anytimeEligible, false);
    assert.deepEqual(shared.applyCustomerArrivalSchedulePolicy(slots, day, [row('legacy-friday','15:00',1,{},day)]), []);
  } else {
    assert(offered.some(s=>s.arrivalOptions.includes('morning')));
    assert(offered.some(s=>s.arrivalOptions.includes('afternoon')));
    assert(offered.some(s=>s.anytimeEligible !== false));
  }
}

(async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    for (const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits']) {
      await db.exec(fs.readFileSync('supabase/migrations/'+name+'.sql','utf8'));
    }
    const insert = b => db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1) returning *',[JSON.stringify(b)]);
    await insert(legacy[0]); await insert(legacy[1]);
    const legacyFriday = row('legacy-friday', '15:00', 1, {arrivalPreference:{flexible:true,windowStart:'08:00',windowEnd:'18:00',confirmationStatus:'pending'}}, '2030-11-22');
    await insert(legacyFriday);
    const before = (await db.query('select id,schedule,estimate from bookings order by id')).rows;
    await db.exec(fs.readFileSync('supabase/migrations/20261130000000_four_hour_gap_friday_only.sql','utf8'));
    assert.deepEqual((await db.query('select id,schedule,estimate from bookings order by id')).rows, before, 'Migration preserves customer agreements, prices and payment data');
    assert.equal((await db.query('select iman_booking_day_planner_version() v')).rows[0].v,4, 'Prior release stays compatible during rollout');
    assert.equal((await db.query('select iman_booking_scheduling_policy_version() v')).rows[0].v,1);
    await db.exec("update bookings set notes='Internal note' where id='old-a'");
    assert.equal((await db.query("select calendar_policy_version v from bookings where id='old-a'")).rows[0].v,1);
    await assert.rejects(insert(row('too-soon','16:59',1)), /No daily schedule/);
    const next = (await insert(row('boundary','17:00',1))).rows[0];
    assert.equal(next.calendar_policy_version,2);
    await assert.rejects(db.query("update bookings set schedule=$1 where id='old-b'",[iso('12:30')]), /No daily schedule/);
    assert.equal((await db.query("select schedule from bookings where id='old-b'")).rows[0].schedule,iso('12:00'));
    await db.exec("update bookings set status='Completed' where id='old-b'");
    assert.equal((await db.query("select calendar_policy_version v from bookings where id='old-b'")).rows[0].v,1);
    await assert.rejects(insert(row('friday-competitor','08:00',1,{},'2030-11-22')), /Friday already/);
    await db.query("update bookings set schedule=$1,estimate=jsonb_set(estimate,'{arrivalPreference,confirmationStatus}','\"confirmed\"') where id='legacy-friday'",[iso('14:00','2030-11-22')]);
    assert.equal((await db.query("select calendar_policy_version v from bookings where id='legacy-friday'")).rows[0].v,1,'Confirming an agreed arrival window preserves legacy status');
    await db.exec("update bookings set status='Completed' where id='legacy-friday'");
    await db.exec('delete from bookings where id is not null');

    for (const day of ['2030-11-18','2030-11-19','2030-11-20','2030-11-21','2030-11-23','2030-11-24']) {
      await insert(row('first-'+day,'08:00',4,{},day));
      await assert.rejects(insert(row('early-'+day,'15:59',1,{},day)), /No daily schedule/);
      await insert(row('second-'+day,'16:00',1,{},day));
    }
    await insert(row('friday','08:00',1,{},'2030-11-22'));
    await assert.rejects(db.exec("update bookings set estimate=jsonb_set(estimate,'{arrivalPreference}','{\"flexible\":true,\"windowStart\":\"08:00\",\"windowEnd\":\"18:00\"}') where id='friday'"), /Friday/);
    await assert.rejects(insert(row('friday-late','15:00',1,{},'2030-11-22')), /Friday/);
    await db.exec("update bookings set status='Cancelled' where id='friday'");
    await assert.rejects(insert(row('friday-non8','08:30',1,{},'2030-11-22')), /Friday/);
    await assert.rejects(insert(row('friday-anytime','08:00',1,{arrivalPreference:{key:'any_day',flexible:true,windowStart:'08:00',windowEnd:'18:00'}},'2030-11-22')), /Friday/);
    await insert(row('friday-replacement','08:00',1,{},'2030-11-22'));
    await db.exec('delete from bookings where id is not null');
    const flexible = {arrivalPreference:{key:'any_day',flexible:true,windowStart:'08:00',windowEnd:'17:00'}};
    await insert(row('flex','15:00',2.5,flexible));
    const racing = await Promise.allSettled([insert(row('race-a','08:00',2.5,flexible)),insert(row('race-b','08:00',2.5,flexible))]);
    assert.equal(racing.filter(r=>r.status==='fulfilled').length,1,'Only one competing reservation can take the remaining capacity');
    const planned = (await db.query('select lower(busy) s,upper(busy) e from booking_calendar_slots order by lower(busy)')).rows;
    assert.equal(Date.parse(planned[1].s)-Date.parse(planned[0].s),6.5*3600000,'Two and a half service hours plus four-hour separation');
    await db.exec('delete from bookings where id is not null');
    // Adding work extends one reservation; it does not add a gap inside the job.
    await insert(row('combined','08:00',2));
    await db.exec("update bookings set estimate=jsonb_set(estimate,'{calendarReservationHours}','5') where id='combined'");
    await assert.rejects(insert(row('after-combined-early','15:59',1)),/No daily schedule/);
    await insert(row('after-combined','16:00',1));
    assert.equal((await db.query("select schedule from bookings where id='combined'")).rows[0].schedule,iso('08:00'));
    await db.exec('delete from bookings where id is not null');
    // A Thursday/Friday pair still reserves both days at the same 8 AM start.
    await insert(row('pair','08:00',2,{secondVisitSchedule:iso('08:00','2030-11-22'),arrivalPreference:{key:'morning',flexible:false}},'2030-11-21'));
    assert.equal((await db.query("select count(*)::int n from booking_calendar_slots where booking_id='pair'")).rows[0].n,2);
    await assert.rejects(insert(row('second-visit-conflict','16:00',1,{},'2030-11-22')),/Friday/);
    assert.equal((await db.query("select has_function_privilege('anon','iman_booking_scheduling_policy_version()','execute') allowed")).rows[0].allowed,false);
    assert.equal((await db.query("select has_function_privilege('service_role','iman_booking_scheduling_policy_version()','execute') allowed")).rows[0].allowed,true);
    console.log('Four-hour scheduling: all weekdays, Friday-only 8 AM, exact boundaries, legacy preservation, competing reservations, added-service continuity and both visits passed.');
  } finally { await db.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
