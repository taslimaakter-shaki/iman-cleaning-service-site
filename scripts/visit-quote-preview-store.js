const { PGlite } = require("@electric-sql/pglite");
const fs = require("node:fs");
const {create} = require("../api/crm/_visit-quote");
const {buildMessages} = require("../api/crm/_visit-messages");
const sample = require("./visit-quote-sample");
const { applyPromotion, PROMOTIONS } = require("../api/booking/_promo");

function discountedSample() {
  const booking = sample();
  const estimate = applyPromotion(booking.estimate, PROMOTIONS.RETURNING5);
  estimate.payment = {totalCents:estimate.priceCents, paidCents:Math.round(estimate.priceCents / 4)};
  return {...booking, id:"sample-discount", estimate};
}

async function fixture({call, deliver, calendar = false} = {}) {
  const pg = new PGlite();
  await pg.exec("create role anon; create role authenticated; create role service_role bypassrls;" +
    fs.readFileSync(require.resolve("../supabase-schema.sql"),"utf8").match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0] +
    "create table staff_desk_employees(id text, active boolean, web_session_hash text, web_session_expires_at timestamptz, session_hash text, session_expires_at timestamptz);" +
    "create table staff_desk_assignments(kind text, task_id text, employee_ids text[]);");
  if (calendar) {
    for (const name of ["20260910_shared_booking_calendar","20261025_flexible_arrival_reservations",
      "20261031_capacity_based_flexible_booking","20261101_flexible_day_planning","20261102_calendar_safe_delete",
      "20261101_six_hour_anytime_rule","20261105_consecutive_visits"]) {
      await pg.exec(fs.readFileSync(require.resolve("../supabase/migrations/" + name + ".sql"),"utf8"));
    }
  }
  await pg.exec(fs.readFileSync(require.resolve("../supabase/migrations/20261127000000_crm_added_services.sql"),"utf8"));
  const sql = fs.readFileSync(require.resolve("../supabase/migrations/20261225040000_staff_visit_quotes.sql"),"utf8");
  await pg.exec(sql);
  await pg.exec(sql);
  const smsSql = fs.readFileSync(require.resolve("../supabase/migrations/20261225110000_staff_visit_approval_sms.sql"),"utf8");
  await pg.exec(smsSql);
  await pg.exec(smsSql);
  await pg.exec("insert into staff_desk_employees values('IMAN-000001',true,'test',now()+interval '1 day','test',now()+interval '1 day'),('IMAN-000002',true,'test',now()+interval '1 day','test',now()+interval '1 day')");
  const bookings = new Map();
  const sent = new Map(), original = new Map(), acknowledgments = new Map(), holds = new Map();
  for (const booking of [sample(), sample("move"), sample("recurring",2), sample("post"), {...sample(),id:"sample-review"}, discountedSample()]) {
    if (calendar) booking.schedule = new Date(Date.parse(booking.schedule) + bookings.size * 86400000).toISOString();
    const {id,estimate} = booking;
    const p = estimate.payment;
    p.stripeCustomerId = "cus_simulated";
    p.paymentMethodId = "pm_simulated";
    p.paymentType = "deposit_25";
    p.balanceCollection = "automatic_48h_authorization";
    p.depositCents = p.paidCents;
    p.remainingCents = p.totalCents - p.paidCents;
    p.remaining = {status:"authorized",amountCents:p.remainingCents,paymentIntentId:"pi_original"};
    original.set(id,structuredClone(booking));
    bookings.set(id, booking);
    await pg.query("insert into bookings select * from jsonb_populate_record(null::bookings,$1)",[
      {...booking,created_at:new Date().toISOString(),schedule_label:"",bedrooms_label:"",bathrooms_label:"",sqft:0,notes:""}
    ]);
    await pg.query("insert into staff_desk_assignments values('booking',$1,'{IMAN-000001,IMAN-000002}')",[id]);
  }
  const store = {
    async decisionLeader() { return "leader@example.test"; },
    async find(key, value) {
      if (!["booking_id","token_hash"].includes(key)) throw Error("Invalid key");
      return (await pg.query("select * from staff_visit_quotes where " + key + "=$1",[value])).rows[0];
    },
    async write({p_booking,p_expected,p_version,p_operation,p_data}) {
      const row = (await pg.query("select * from staff_visit_quote_transition($1,$2,$3,$4,$5)",[p_booking,p_expected,p_version,p_operation,p_data])).rows[0];
      bookings.get(p_booking).estimate = (await pg.query("select estimate from bookings where id=$1",[p_booking])).rows[0].estimate;
      return row;
    },
    async recordAcknowledgment(id, {email, sms}) {
      await pg.query("update staff_visit_quotes set invoice_status=$2,approval_sms_status=$3 where booking_id=$1 and invoice_status='preparing'",[id,"ack_" + email,sms]);
    },
    async delivered(id, delivery) { await pg.query("update staff_visit_quotes set delivery=$2 where booking_id=$1",[id,delivery]); }
  };
  const lookup = async id => bookings.get(id);
  const send = async ({id,client_name}, token) => {
    const {sms:message, text:emailText} = buildMessages("[preview link]",client_name);
    sent.set(id,{token, message, emailText});
    return "both";
  };
  async function stripe(path, options) {
    if (path !== "payment_intents") throw Error("Unexpected test payment");
    const {key, params:p} = options;
    const intent = {id:"pi_sample_" + p["metadata[added_service_id]"],customer:p.customer,payment_method:p.payment_method,
      amount:p.amount, amount_capturable:p.amount, status:"requires_capture",currency:p.currency,capture_method:p.capture_method,
      metadata:{added_service_id:p["metadata[added_service_id]"],parent_booking_id:p["metadata[parent_booking_id]"]}};
    if (!holds.has(key)) holds.set(key,intent);
    return call ? call(path,options,holds.get(key)) : holds.get(key);
  }
  const confirmationTexts = [], leaderEmails = [];
  const service = create({store, lookup, send, stripe, syncCalendar:async () => {},
    deliverLeader:async message => {leaderEmails.push(message);},
    deliverSms:async (phone, body) => {
      confirmationTexts.push({phone,body});
      return {status:"sent"};
    },
    deliver:deliver || (async data => {acknowledgments.set(data.booking.id,data);})});
  const ctx = (id, employeeId="IMAN-000001") => ({taskId:id,booking:bookings.get(id),visit:"1",employeeId,session:"test",web:true});
  const staff = (id,body,employee) => service.staff(ctx(id,employee),body,async () => {});
  async function reset(id) {
    sent.delete(id);
    acknowledgments.delete(id);
    const booking = structuredClone(original.get(id));
    bookings.set(id,booking);
    // Recreate only the selected disposable sample, including its original ledger.
    await pg.transaction(async tx => {
      await tx.query("delete from staff_visit_quotes where booking_id=$1",[id]);
      await tx.exec("alter table bookings disable trigger iman_visit_billing_guard; select set_config('iman.added_service_write','on',true)");
      await tx.query("update bookings set estimate=$2 where id=$1",[id,booking.estimate]);
      await tx.exec("alter table bookings enable trigger iman_visit_billing_guard");
    });
    if (id === "sample-review" || id === "sample-discount") {
      const {version} = await staff(id);
      const edits = id === "sample-review" ? {
        "0/bedrooms":"2","0/bedrooms:2/clutter":"low","0/bedrooms:2/dust":"none",
        "0/propertyHasPets":"yes","0/petsSecured":"yes","0/propertyPetCount":"1","0/propertyPetType":"cats"
      } : {"0/kitchens:1/grease":"some"};
      const {digest} = await staff(id,{action:"calculate",edits,version});
      await staff(id,{action:"confirm",edits,version,digest});
    }
  }
  return {pg, store, bookings, sent, staff, service, ctx, reset, acknowledgments, confirmationTexts, leaderEmails, holds};
}
module.exports = fixture;
