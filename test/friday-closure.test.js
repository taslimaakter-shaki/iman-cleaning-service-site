const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { PGlite } = require('@electric-sql/pglite');
const shared = require('../api/booking/_shared');
const iso = (day, time = '08:00') => shared.toZonedIso(day, time);
const row = (id, day, extra = {}, time = '08:00') => ({
  id, status: 'Confirmed', created_at: new Date().toISOString(), schedule: iso(day, time),
  service: 'hourly', service_label: 'Hourly Cleaning', schedule_label: '', bedrooms_label: '', bathrooms_label: '',
  sqft: 0, client_name: 'Scheduling Test', phone: '', email: '', address: '', notes: '', addons: [],
  estimate: { teamHours: 2, calendarReservationHours: 3, ...extra }
});
const slot = day => ({ date: day, time: '08:00', value: iso(day), teamHours: 2,
  arrivalPolicy: 'sequential', flexibleEligible: true, anytimeEligible: false, arrivalOptions: ['morning'] });
const clientSource = fs.readFileSync('book-now.js', 'utf8');
const client = vm.createContext({});
vm.runInContext(clientSource.slice(clientSource.indexOf('  const isClosedBookingDate ='), clientSource.indexOf('  const monthKeyForDate =')), client);
for (const friday of ['2030-03-08', '2030-03-15', '2030-11-01', '2030-11-08', '2030-11-22']) {
  assert(shared.isClosedBookingDate(friday));
  assert.equal(shared.nextSequentialStart(friday, 3), null);
  client.slots = [slot(friday), { ...slot(friday), arrivalPolicy: 'exact_8am' }];
  assert.equal(vm.runInContext('applyClientArrivalSchedulePolicy(slots).length', client), 0, 'Cached Friday starts are discarded across daylight-saving changes');
}
for (const days of [['2030-11-21','2030-11-22'], ['2030-11-22','2030-11-23']]) {
  assert.equal(shared.consecutiveArrivalSlots(days.map(slot)).length, 0);
  client.slots = [{ ...slot(days[0]), fixedSecondStart: iso(days[1]) }];
  assert.equal(vm.runInContext('applyClientArrivalSchedulePolicy(slots).length', client), 0);
}
assert.equal(shared.consecutiveArrivalSlots(['2030-11-23','2030-11-24'].map(slot)).length, 1, 'Saturday/Sunday remains available');

(async () => {
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated; create role service_role;');
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    const migrate = name => db.exec(fs.readFileSync('supabase/migrations/' + name + '.sql', 'utf8'));
    for (const name of ['20260910_shared_booking_calendar','20261025_flexible_arrival_reservations','20261031_capacity_based_flexible_booking','20261101_flexible_day_planning','20261102_calendar_safe_delete','20261101_six_hour_anytime_rule','20261105_consecutive_visits']) await migrate(name);
    const insert = booking => db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1) returning *', [JSON.stringify(booking)]);
    await insert(row('existing', '2030-11-22'));
    await insert(row('flexible', '2030-11-29', { arrivalPreference: { key:'any_day', flexible:true, windowStart:'08:00', windowEnd:'17:00', confirmationStatus:'pending' } }, '15:00'));
    await insert(row('pair', '2030-12-05', { secondVisitSchedule: iso('2030-12-06'), arrivalPreference:{key:'morning',flexible:false} }));
    await insert({ ...row('draft', '2030-12-13', {calendarReservation:{state:'draft'}}), status:'New' });
    await insert({ ...row('held', '2030-12-20', {calendarReservation:{state:'open'}}), status:'New' });
    await migrate('20261130000000_four_hour_gap_friday_only');
    await migrate('20261201000000_sequential_arrival_guard');
    const before = (await db.query('select to_jsonb(b) b from bookings b order by id')).rows;
    await migrate('20261204000000_fridays_closed');
    assert.deepEqual((await db.query('select to_jsonb(b) b from bookings b order by id')).rows, before, 'Migration does not alter existing customers, appointments or payments');

    for (const time of ['08:00','09:00','14:00']) await assert.rejects(insert(row('new-'+time, '2030-12-13', {}, time)), /closed on Fridays/);
    await assert.rejects(insert({ ...row('held-new', '2030-12-13', {calendarReservation:{state:'creating'}}), status:'New' }), /closed on Fridays/);
    await assert.rejects(db.exec("update bookings set estimate=jsonb_set(estimate,'{calendarReservation,state}','\"creating\"') where id='draft'"), /closed on Fridays/, 'An old draft cannot newly reserve Friday');
    await assert.rejects(insert(row('new-second', '2030-12-12', {secondVisitSchedule:iso('2030-12-13')})), /closed on Fridays/);
    await assert.rejects(insert(row('new-first', '2030-12-13', {secondVisitSchedule:iso('2030-12-14')})), /closed on Fridays/);
    assert.equal((await db.query("select count(*)::int n from bookings where id in ('new-first','new-second')")).rows[0].n, 0, 'Rejected pairs leave no partial booking');
    await insert(row('other-day', '2030-12-17'));
    await assert.rejects(db.query("update bookings set schedule=$1 where id='other-day'", [iso('2030-12-13')]), /closed on Fridays/);
    await assert.rejects(db.query("update bookings set schedule=$1 where id='existing'", [iso('2030-12-13')]), /closed on Fridays/);
    await assert.rejects(db.query("update bookings set schedule=$1 where id='existing'", [iso('2030-11-22','09:00')]), /closed on Fridays/);

    await db.exec("update bookings set notes='Existing service',status='Completed',estimate=jsonb_set(estimate,'{calendarReservationHours}','4') where id='existing'");
    await db.exec("update bookings set status='Confirmed' where id='held'");
    await db.exec("update bookings set status='Completed' where id='pair'");
    await db.query("update bookings set schedule=$1,estimate=jsonb_set(estimate,'{arrivalPreference,confirmationStatus}','\"confirmed\"') where id='flexible'", [iso('2030-11-29','14:00')]);
    await db.query("update bookings set schedule=$1 where id='existing'", [iso('2030-11-23')]);
    await db.exec("update bookings set status='Cancelled' where id='held'");
    await assert.rejects(db.exec("update bookings set status='Confirmed' where id='held'"), /closed on Fridays/, 'A released Friday does not reopen');

    await insert(row('weekend', '2030-12-14', {secondVisitSchedule:iso('2030-12-15'),arrivalPreference:{key:'morning',flexible:false}}));
    await assert.rejects(insert({...row('utc-friday','2030-12-21'), schedule:'2030-12-21T01:00:00Z'}), /closed on Fridays/, 'Closure uses New York local date');
    assert.equal((await db.query("select has_function_privilege('anon','iman_booking_friday_closure_version()','execute') allowed")).rows[0].allowed, false);
    assert.equal((await db.query("select has_function_privilege('service_role','iman_booking_friday_closure_version()','execute') allowed")).rows[0].allowed, true);
    assert.equal((await db.query('select iman_booking_friday_closure_version() v')).rows[0].v, 1);
    assert.equal((await db.query('select iman_booking_sequence_policy_version() v')).rows[0].v, 1, 'Previous release remains compatible during rollout');
    console.log('Friday closure: no new starts, cached choices removed, both visits checked, checkout holds and reschedules blocked, existing commitments preserved, weekend availability and migration permissions passed.');
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
