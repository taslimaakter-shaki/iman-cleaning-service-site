const assert = require("node:assert/strict");
const fixture = require("../scripts/visit-quote-preview-store");
const { totals, active } = require("../api/booking/_added-services-model");
const { captureRemainingBalance } = require("../api/booking/_payments");
const { captureAll } = require("../api/crm/_added-services");
const { buildFinalPaymentReceiptPdf } = require("../api/booking/_final-payment-receipt-pdf");
const { buildCompletionReceiptEmail } = require("../api/booking/_completion-receipt");
const { cleanerSections } = require("../api/booking/_cleaner-pdf");
const db = require("../api/booking/_additional-store");

(async () => {
  const id = "sample-discount";
  let behavior = "ok";
  const calls = [];
  const f = await fixture({calendar:true,call: async (path,options,intent) => {
    calls.push(options);
    if (behavior === "timeout") throw Error("Response lost");
    if (behavior === "mismatch") return {...intent,amount:intent.amount+1};
    if (behavior === "decline") return {...intent,status:"requires_payment_method",amount_capturable:0};
    return intent;
  }});
  const {service,store,bookings,pg,staff,sent,reset,acknowledgments,confirmationTexts,holds} = f;
  function checkAcknowledgment(key) {
    const message = acknowledgments.get(key);
    assert.deepEqual(confirmationTexts.at(-1),{phone:bookings.get(key).phone,body:message.sms});
    assert.doesNotMatch(message.sms,/\$|https?:|attached|hold|card|\.pdf|payment/i);
    assert.equal(message.subject,"Your cleaning plan is confirmed");
    assert.match(message.text,/Thank you for approving/);
    assert.match(message.text,/final invoice after your cleaning is complete/);
    assert.doesNotMatch(message.text + message.html,/\$|attached|hold|card|href=|payment|subtotal/i);
    assert.doesNotMatch(Buffer.from(message.raw,"base64url").toString(),/attachment|application\/pdf|multipart\/mixed|filename=/i);
    assert.equal(message.pdf,undefined);
  }
  const customer = (action, key=id, more={}) => service.customer({action,token:sent.get(key).token,...more});
  const approve = () => customer("approved",id,{grease:true,authorizeHold:true,total:1,amountCents:1,paymentMethodId:"tampered"});
  const read = async key => (await pg.query("select estimate from bookings where id=$1",[key])).rows[0].estimate;
  async function propose(key,edits) {
    const {version} = await staff(key);
    const {digest} = await staff(key,{action:"calculate",version,edits});
    await staff(key,{action:"confirm",version,edits,digest});
  }
  async function captureBase(booking) {
    const requests = [];
    const capture = () => captureRemainingBalance({
      bookingId:booking.id, getBookingRecord:async () => booking,
      stripeCall:async req => {
        requests.push(req);
        return {id:"pi_original",status:"succeeded",amount_received:req.params.amount_to_capture ?? booking.estimate.payment.remainingCents};
      },
      updateEstimate:async (key,estimate) => {await pg.query("update bookings set estimate=$2 where id=$1",[key,estimate]);},
      notify:async () => {}
    });
    assert.equal((await capture()).status,"captured");
    assert.equal((await capture()).status,"already_captured");
    assert.equal(requests.length,1);
    return requests[0];
  }
  try {
    const close = estimate => pg.query("select staff_visit_quote_close($1,$2)",[id,estimate]);
    await reset(id);
    await close(await read(id));
    await assert.rejects(approve(),/expired/);
    assert.equal(calls.length,0);
    await reset(id);
    const booking = bookings.get(id);
    const initial = structuredClone(booking.estimate);
    const original = initial.payment;
    assert.equal((await customer("view")).plan,"hold");
    assert.doesNotMatch(sent.get(id).message,/hold|card|\$/i);
    assert.doesNotMatch(sent.get(id).emailText,/hold|card|\$/i);
    await assert.rejects(customer("approved",id,{grease:true}),/temporary card hold/);
    assert.equal(calls.length,0);
    // A later visit fits the original reservation but conflicts with the extension.
    const other = await pg.query("select * from bookings where id=$1",[id]);
    await pg.query("insert into bookings select * from jsonb_populate_record(null::bookings,$1)",
      [{...other.rows[0],id:"another",schedule:new Date(Date.parse(booking.schedule)+4.5*3600000).toISOString()}]);
    await assert.rejects(approve(),/overlap|conflict|schedule|fit|time|available/i);
    assert.equal(calls.length,0);
    assert.equal((await customer("view")).status,"pending");
    assert.equal(confirmationTexts.length,0);
    await pg.query("delete from bookings where id='another'");
    const race = await Promise.allSettled([approve(),approve()]);
    assert.equal(race.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(calls.length,1);
    assert.equal(calls[0].params.amount,10343);
    assert.equal(calls[0].params.capture_method,"manual");
    assert.equal(calls[0].params.payment_method,"pm_simulated");
    assert.equal(calls[0].params["metadata[booking_id]"],undefined);
    assert.equal((await staff(id)).status,"approved");
    const page = await customer("view");
    assert.equal(page.acknowledgmentSent,true);
    assert.equal(page.acknowledgmentSmsSent,true);
    assert.equal(page.invoiceSent,undefined);
    assert.doesNotMatch(JSON.stringify(page),/paymentIntent|paidCents|pm_simulated|stripe|customerId|items|remainingCents|subtotal/);
    await assert.rejects(close(initial),/Booking changed/);
    await close(await read(id));
    assert.deepEqual(booking.estimate.payment,original);
    assert.equal(booking.estimate.teamHours,3);
    assert.deepEqual(totals(booking),{original:34200,originalPaid:8550,added:10343,total:44543,paid:8550,remaining:35993,held:10343});
    checkAcknowledgment(id);
    assert.doesNotMatch(JSON.stringify(cleanerSections(booking)),/Visit adjustment|103\.43|445\.43|pi_sample/);
    await assert.rejects(approve(),/answered/);
    await assert.rejects(customer("kept"),/answered/);
    await assert.rejects(pg.query("update bookings set status='Completed' where id=$1",[id]),/Collect or remove/);
    assert.equal((await store.find("booking_id",id)).invoice_status,"ack_sent");
    assert.equal((await store.find("booking_id",id)).approval_sms_status,"sent");
    assert.equal(confirmationTexts.length,1);
    // Run the CRM's actual completion logic with the disposable SQL ledger and a fake gateway.
    const nativeFetch = global.fetch, rpc = db.rpc, secret = process.env.STRIPE_SECRET_KEY;
    const captures = [];
    try {
      db.rpc = async (name,p) => {
        assert.equal(name,"iman_added_service_transition");
        return (await pg.query("select iman_added_service_transition($1,$2,$3,$4) as result",
          [p.p_booking_id,p.p_id,p.p_operation,p.p_payload])).rows[0].result;
      };
      process.env.STRIPE_SECRET_KEY = "sk_test_fake";
      global.fetch = async (url, options) => {
        const intent = holds.get(calls[0].key);
        if (url.endsWith("/capture")) {
          captures.push(options.body.get("amount_to_capture"));
          return Response.json({...intent,status:"succeeded",amount_received:10343});
        }
        assert(url.endsWith("/"+intent.id));
        return Response.json(intent);
      };
      await captureAll(booking);
      booking.estimate = await read(id);
      await captureAll(booking);
      assert.deepEqual(captures,["10343"]);
    } finally {
      global.fetch=nativeFetch;
      db.rpc=rpc;
      if (secret === undefined) delete process.env.STRIPE_SECRET_KEY; else process.env.STRIPE_SECRET_KEY=secret;
    }
    const balance = await captureBase(booking);
    assert.equal(balance.path,"payment_intents/pi_original/capture");
    assert.equal(totals(booking).paid,44543);
    assert.equal(totals(booking).remaining,0);
    const finalPdf = await buildFinalPaymentReceiptPdf({booking});
    const finalEmail = buildCompletionReceiptEmail(booking,finalPdf);
    assert.equal(finalEmail.subject,"Your final paid invoice");
    const raw = Buffer.from(finalEmail.raw,"base64url").toString();
    assert.equal(raw.match(/Content-Disposition: attachment/g).length,1);
    assert.ok(raw.includes("IMAN-Cleaning-Final-Invoice-" + id + ".pdf"));
    assert.ok(raw.replace(/\r\n/g,"").includes(finalPdf.toString("base64")));

    await reset(id);
    behavior="decline";
    const declined=await approve();
    assert.equal(declined.plan,"declined");
    assert.equal(declined.status,"pending");
    assert.equal(active(bookings.get(id)).length,0);
    assert.equal(totals(bookings.get(id)).total,34200);
    assert.equal(bookings.get(id).estimate.teamHours,2.25);
    assert.equal(acknowledgments.has(id),false);
    await assert.rejects(approve(),/Contact IMAN/);
    assert.equal((await customer("kept")).status,"kept");
    assert.equal(acknowledgments.has(id),false);
    assert.equal(confirmationTexts.length,1);

    await reset(id);
    behavior="timeout";
    assert.equal((await approve()).status,"processing");
    const key = calls.at(-1).key;
    assert.equal((await staff(id)).status,"processing");
    await assert.rejects(close(await read(id)),/pending visit authorization/);
    assert.equal(totals(bookings.get(id)).total,34200);
    await assert.rejects(customer("kept"),/answered/);
    await assert.rejects(approve(),/answered/);
    const count=calls.length;
    assert.equal((await customer("view")).status,"processing");
    assert.equal(calls.length,count);
    behavior="mismatch";
    assert.equal((await customer("check")).status,"processing");
    assert.equal(acknowledgments.has(id),false);
    assert.equal(confirmationTexts.length,1);
    behavior="ok";
    assert.equal((await customer("check")).status,"approved");
    assert.equal(confirmationTexts.length,2);
    checkAcknowledgment(id);
    assert.equal(calls.at(-1).key,key);
    assert.equal(holds.size,3);

    await reset(id);
    const baseWrite = store.write;
    store.write = async args => {
      if (args.p_operation === "authorized") throw Error("Database temporarily offline");
      return baseWrite(args);
    };
    assert.equal((await approve()).status,"processing");
    store.write = baseWrite;
    assert.equal((await customer("check")).status,"approved");
    assert.equal(active(bookings.get(id)).length,1);
    assert.equal(holds.size,4);

    await reset(id);
    bookings.get(id).estimate.payment.paymentMethodId = "";
    assert.equal((await customer("view")).plan,"office");
    await assert.rejects(approve(),/Contact IMAN/);
    assert.equal(acknowledgments.has(id),false);
    const before = calls.length;
    const move = "sample-move";
    await propose(move,{"0/k0/excludeKitchenItems":"yes","0/k0/excludeCabinets":"yes"});
    assert.equal((await customer("view",move)).plan,"reduce");
    assert.equal((await customer("approved",move)).status,"approved");
    assert.equal((await staff(move)).status,"approved");
    const smaller=bookings.get(move);
    checkAcknowledgment(move);
    assert.equal(totals(smaller).total,45000);
    assert.equal(smaller.estimate.payment.remaining.authorizedCents,36000);
    assert.equal((await captureBase(smaller)).params.amount_to_capture,33000);
    assert.equal(smaller.estimate.payment.paidCents,45000);
    assert.equal(smaller.estimate.payment.remainingCents,0);
    const same="sample-deep";
    await propose(same,{"0/propertyHasPets":"yes","0/petsSecured":"yes","0/propertyPetCount":"1","0/propertyPetType":"other","0/propertyOtherPetType":"Bird","0/propertySheddingPetCount":"0"});
    assert.equal((await customer("approved",same)).plan,"same");
    assert.equal((await staff(same)).status,"approved");
    checkAcknowledgment(same);
    assert.equal(confirmationTexts.length,5);
    assert.equal(totals(bookings.get(same)).total,36000);
    assert.equal(calls.length,before);
    console.log("Visit billing passed with temporary PostgreSQL, approval acknowledgments and one paid invoice attachment at completion.");
  } finally {await pg.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
