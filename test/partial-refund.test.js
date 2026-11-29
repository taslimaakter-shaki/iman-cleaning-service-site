const assert = require('node:assert/strict');
const fs = require('node:fs');
const {PGlite} = require('@electric-sql/pglite');
const store = require('../api/booking/_additional-store');
const service = require('../api/crm/_partial-refund');
const model = require('../api/booking/_partial-refunds');
const clone = structuredClone;

(async()=>{
  const db = new PGlite(), nativeFetch = global.fetch;
  try {
    await db.exec('create role anon;create role authenticated;create role service_role;');
    await db.exec(fs.readFileSync('supabase-schema.sql','utf8').match(/create table if not exists public.bookings \([\s\S]*?\n\);/)[0]);
    await db.exec(fs.readFileSync('supabase/migrations/20261127000000_crm_added_services.sql','utf8'));
    await db.exec(fs.readFileSync('supabase/migrations/20261129000000_completed_booking_partial_refunds.sql','utf8'));
    await db.exec(fs.readFileSync('supabase/migrations/20261129010000_partial_refund_email_receipts.sql','utf8'));
    const fixture = {id:'BK-REFUND-TEST',status:'Completed',created_at:new Date().toISOString(),service:'deep',service_label:'Deep Cleaning',schedule:'2030-01-01T08:00:00-05:00',schedule_label:'',bedrooms_label:'',bathrooms_label:'',sqft:0,client_name:'Preview Customer',phone:'2025550100',email:'preview@example.test',address:'Test address',addons:[],notes:'',estimate:{total:630,payment:{status:'paid',paymentType:'deposit_25',stripeCustomerId:'cus_test',totalCents:63000,depositCents:15750,paidCents:63000,depositPaymentIntentId:'pi_deposit',remainingCents:0,remaining:{status:'captured',amountCents:47250,paymentIntentId:'pi_balance'}},addedServices:[{id:'extra',status:'captured',confirmedAt:'2026-11-20',amountCents:30400,paymentIntentId:'pi_added',quote:{pkg:{serviceLabel:'Hourly Cleaning'}}}]}};
    let additional = [], intents, refunds, keys, posts, loseResponse = false, failWrite = false, nextStatus = 'succeeded';
    let emails=[], emailError=false;
    require('../api/quote/_shared').getGoogleClients=()=>({gmail:{users:{messages:{send:async({requestBody})=>{
      emails.push(Buffer.from(requestBody.raw,'base64url').toString());
      if(emailError)throw new Error('Email response lost');
      return {data:{id:'mock_email'}};
    }}}}});
    function resetStripe() {
      emails=[];emailError=false;
      refunds = new Map();keys = new Map();posts=[];nextStatus='succeeded';additional=[];
      intents=new Map(['deposit','balance','added','additional'].map((name,i)=>{
        const amount=[15750,47250,30400,16000][i];
        return [`pi_${name}`,{id:`pi_${name}`,amount_received:amount,currency:'usd',status:'succeeded',customer:'cus_test',latest_charge:{id:`ch_${name}`,payment_intent:`pi_${name}`,paid:true,captured:true,disputed:false,amount_refunded:0,payment_method_details:{card:{brand:'visa',last4:'4242'}}}}];
      }));
    }
    const current=async()=>clone((await db.query('select * from bookings where id=$1',[fixture.id])).rows[0]);
    require('../api/booking/_shared').getBooking=async id=>id===fixture.id?current():null;
    const reset=async()=>{
      await db.exec('truncate bookings');
      await db.query('insert into bookings select * from jsonb_populate_record(null::bookings,$1)',[JSON.stringify(fixture)]);
      resetStripe();
    };
    store.request=async path=>{assert.match(path,/^iman_additional_work_orders\?/);return clone(additional);};
    store.rpc=async(name,p)=>{
      assert(['iman_partial_refund_transition','iman_partial_refund_notice'].includes(name));
      if(failWrite && p.p_operation==='record'){failWrite=false;throw new Error('database write lost');}
      return (await db.query(`select ${name}($1,$2,$3,$4) result`,[p.p_booking_id,p.p_id,p.p_operation,JSON.stringify(p.p_payload)])).rows[0].result;
    };
    process.env.STRIPE_SECRET_KEY='sk_test_mock';process.env.BOOKING_MANAGEMENT_SECRET='test-refund-key';
    global.fetch=async(url,options={})=>{
      assert.match(url,/^https:\/\/api.stripe.com\/v1\//,'No real providers may be contacted');
      const u=new URL(url),path=u.pathname.replace('/v1/','');let data;
      if(path.startsWith('payment_intents/')) data=intents.get(path.split('/')[1]);
      else if(path==='refunds' && options.method==='GET') {
        let list=[...refunds.values()].filter(r=>r.charge===u.searchParams.get('charge'));
        const after=u.searchParams.get('starting_after');if(after)list=list.slice(list.findIndex(r=>r.id===after)+1);
        data={data:list.slice(0,100),has_more:list.length>100};
      } else if(path.startsWith('refunds/')) data=refunds.get(path.split('/')[1]);
      else if(path==='refunds' && options.method==='POST') {
        const params=new URLSearchParams(options.body),key=options.headers['Idempotency-Key'];
        if(keys.has(key))data=refunds.get(keys.get(key));
        else {
          const charge=params.get('charge'),intent=[...intents.values()].find(i=>i.latest_charge.id===charge),amount=Number(params.get('amount'));
          assert(amount<=intent.amount_received-intent.latest_charge.amount_refunded,'Never over-refund a charge');
          data={id:`re_${refunds.size+1}`,charge,payment_intent:intent.id,amount,currency:'usd',status:nextStatus,metadata:{booking_id:params.get('metadata[booking_id]'),iman_refund_id:params.get('metadata[iman_refund_id]'),staff_reason:params.get('metadata[staff_reason]')}};
          refunds.set(data.id,data);keys.set(key,data.id);posts.push(clone(data));
          if(!['failed','canceled'].includes(nextStatus))intent.latest_charge.amount_refunded+=amount;
        }
        if(loseResponse){loseResponse=false;throw new Error('network lost after Stripe accepted refund');}
      } else throw new Error(`Unexpected request ${options.method} ${path}`);
      assert(data,'Mock response exists');return{ok:true,status:200,json:async()=>clone(data)};
    };
    const preview=async(amount='100',reason='Service adjustment')=>service.handle(await current(),{operation:'preview',amount,reason});
    const confirm=async(review,overrides={})=>service.handle(await current(),{operation:'confirm',confirm:true,amount:(review.amountCents/100).toFixed(2),reason:review.reason,id:review.id,expires:review.expires,reviewKey:review.reviewKey,...overrides});

    await reset();
    for(const amount of ['','0','-1','1.234','Infinity','1e2','999999999']) assert.throws(()=>service.input({amount,reason:'test'}));
    assert.throws(()=>service.input({amount:'1',reason:'  '}),/reason/);
    assert.throws(()=>service.input({amount:'1',reason:'x'.repeat(501)}),/reason/);
    assert.equal(service.input({amount:'12.34',reason:' test '}).amountCents,1234);
    for(const status of ['New','Confirmed','In progress','Cancelled']) assert.throws(()=>model.assertCanStart({...fixture,status}),/Complete/);
    assert.throws(()=>model.assertCanStart({...fixture,estimate:{...fixture.estimate,payment:{...fixture.estimate.payment,provider:'external'}}}),/externally/);
    assert.throws(()=>model.assertCanStart({...fixture,estimate:{...fixture.estimate,payment:{...fixture.estimate.payment,remainingCents:1}}}),/full booking/);
    const held=clone(fixture);held.estimate.addedServices[0].status='authorized';assert.throws(()=>model.assertCanStart(held),/added-service/);
    let review=await preview('400','Incomplete area <review>');
    assert.equal(review.availableCents,93400);assert.equal(posts.length,0,'Preview never refunds');
    assert.deepEqual(review.allocations.map(p=>p.amountCents),[30400,9600]);
    await assert.rejects(confirm(review,{reason:'Changed reason'}),/changed/);
    await assert.rejects(confirm(review,{amount:'401'}),/changed/);
    await assert.rejects(confirm(review,{expires:Date.now()-1}),/expired/);
    await assert.rejects(confirm(review,{confirm:false}),/Review and confirm/);
    assert.equal(posts.length,0);
    const paidBefore=clone(fixture.estimate.payment);
    const result=await confirm(review);assert.equal(result.operation.status,'succeeded');
    assert.equal(result.operation.emailReceipt.status,'sent');assert.equal(emails.length,1);
    assert.match(emails[0],/IMAN-Refund-Receipt/);assert.match(emails[0],/application\/pdf/);
    assert.equal(posts.length,2);assert.equal(posts[0].metadata.staff_reason,'Incomplete area <review>');
    await confirm(review);assert.equal(posts.length,2,'A repeated confirmation never refunds twice');
    assert.equal(emails.length,1,'A repeated confirmation never emails twice');
    assert.equal((await current()).status,'Completed');assert.deepEqual((await current()).estimate.payment,paidBefore,'Original paid history is preserved');
    assert.equal(model.summary(await current()).refundedCents,40000);
    assert.equal((await service.handle(await current(),{operation:'context'})).availableCents,53400);
    await assert.rejects(preview('534.01'),/exceeds/);
    review=await preview('50');await confirm(review);assert.equal(model.summary(await current()).refundedCents,45000);

    // Stale asynchronous saves cannot erase refunds, cancel the booking, or rewrite its payment.
    await db.query('update bookings set notes=$1,estimate=$2 where id=$3',['A note',JSON.stringify(fixture.estimate),fixture.id]);
    assert.equal(model.summary(await current()).refundedCents,45000);
    await assert.rejects(db.query("update bookings set status='Cancelled' where id=$1",[fixture.id]),/stays Completed/);
    await assert.rejects(db.query("update bookings set estimate=jsonb_set(estimate,'{payment,paidCents}','0') where id=$1",[fixture.id]),/original payment/);
    await assert.rejects(db.query('delete from bookings where id=$1',[fixture.id]),/refund history/);

    await reset();review=await preview('400');loseResponse=true;
    assert.equal((await confirm(review)).operation.status,'processing');assert.equal(posts.length,1);
    await assert.rejects(preview('1'),/existing refund/);
    assert.equal((await confirm(review)).operation.status,'succeeded');assert.equal(posts.length,2,'Recovery finds the first refund and issues only the unsubmitted allocation');
    await reset();review=await preview('100');failWrite=true;
    assert.equal((await confirm(review)).needsAttention,true);
    await confirm(review);assert.equal(posts.length,1,'Lost DB response is recovered from Stripe metadata');

    await reset();review=await preview('100');nextStatus='pending';
    assert.equal((await confirm(review)).operation.status,'pending');assert.equal(model.summary(await current()).pendingCents,10000);
    assert.equal(emails.length,0,'Pending refunds do not send a success receipt');
    refunds.get('re_1').status='succeeded';
    await service.handleRefundEvent({type:'refund.updated',data:{object:refunds.get('re_1')}});
    assert.equal((await current()).estimate.partialRefunds[0].status,'succeeded');assert.equal(posts.length,1);assert.equal(emails.length,1,'A pending refund sends its receipt after the verified webhook confirms success');
    await service.handleRefundEvent({type:'refund.updated',data:{object:refunds.get('re_1')}});assert.equal(emails.length,1,'Duplicate webhook cannot resend email');
    refunds.get('re_1').status='failed';intents.get('pi_added').latest_charge.amount_refunded=0;
    await service.handleRefundEvent({type:'refund.failed',data:{object:refunds.get('re_1')}});
    assert.equal((await current()).estimate.partialRefunds[0].status,'failed','A later bank failure is not left marked as successful');assert.equal(emails.length,1);
    await reset();review=await preview('100');nextStatus='failed';
    assert.equal((await confirm(review)).operation.status,'failed');assert.equal(model.summary(await current()).refundedCents,0);
    assert.equal(emails.length,0,'Failed refunds do not send a success receipt');
    assert.equal((await service.handle(await current(),{operation:'context'})).availableCents,93400);

    await reset();
    const a=await preview('100'),b=await preview('100');
    const concurrent=await Promise.allSettled([confirm(a),confirm(b)]);
    assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);assert.equal(posts.length,1,'Only one of two competing reviews is accepted');
    await reset();review=await preview('100');
    await Promise.all([confirm(review),confirm(review)]);assert.equal(posts.length,1,'Concurrent retries share one Stripe key');
    assert.equal(emails.length,1,'Concurrent confirmations claim one email');
    await reset();review=await preview('100');emailError=true;
    assert.equal((await confirm(review)).operation.emailReceipt.status,'uncertain');
    await confirm(review);assert.equal(emails.length,1,'Uncertain email delivery is never blindly resent');assert.equal(posts.length,1);
    await reset();
    await db.query('update bookings set email=$1 where id=$2',['',fixture.id]);
    review=await preview('100');
    assert.equal((await confirm(review)).operation.emailReceipt.status,'failed');assert.equal(emails.length,0);
    await db.query('update bookings set email=$1 where id=$2',['corrected@example.test',fixture.id]);
    const retryEmail=await service.handle(await current(),{operation:'check',id:review.id});
    assert.equal(retryEmail.operation.emailReceipt.status,'sent');assert.equal(posts.length,1,'Retrying a receipt never refunds again');assert.match(emails[0],/To: corrected@example.test/);

    await reset();
    // A dashboard refund is included even if it was never saved in this CRM.
    for(let i=0;i<101;i++)refunds.set(`re_prior_${i}`,{id:`re_prior_${i}`,charge:'ch_added',amount:1,status:'succeeded',metadata:{}});
    intents.get('pi_added').latest_charge.amount_refunded=101;
    assert.equal((await preview()).availableCents,93299,'All Stripe refund pages are read');
    review=await preview();intents.get('pi_added').latest_charge.disputed=true;await assert.rejects(confirm(review),/review in Stripe/);assert.equal(posts.length,0);
    await reset();intents.get('pi_balance').status='requires_capture';await assert.rejects(preview(),/not fully collected/);
    await reset();review=await preview('100');
    refunds.set('re_dashboard',{id:'re_dashboard',charge:'ch_added',amount:100,status:'succeeded',metadata:{}});
    intents.get('pi_added').latest_charge.amount_refunded=100;
    await assert.rejects(confirm(review),/changed/);assert.equal(posts.length,0,'A dashboard refund invalidates an older review');
    await reset();intents.get('pi_added').customer='cus_other';await assert.rejects(preview(),/review in Stripe/);
    await reset();additional=[{id:'work',status:'paid',payment_intent_id:'pi_additional',amount_cents:16000}];
    review=await preview('200');assert.deepEqual(review.allocations.map(p=>p.source),['additional_work','added_service']);await confirm(review);
    await reset();additional=[{status:'processing'}];await assert.rejects(preview(),/additional-work/);
    await reset();review=await preview();loseResponse=true;await confirm(review);
    const op=(await current()).estimate.partialRefunds[0];op.createdAt='2020-01-01';refunds.clear();keys.clear();
    await db.exec("begin;select set_config('iman.partial_refund_write','on',true)");
    await db.query("update bookings set estimate=jsonb_set(estimate,'{partialRefunds}', $1) where id=$2",[JSON.stringify([op]),fixture.id]);await db.exec('commit');
    const stale=await service.handle(await current(),{operation:'check',id:op.id});assert.equal(posts.length,1,'Uncertain operations older than Stripe key retention never post again');
    assert.match(stale.operation.lastError,/manual verification in Stripe/);
    console.log('Partial refunds: completed/collected-only, amount/reason review, allocation, prior refunds, pagination, failed/pending states, concurrency, crash recovery and durable audit protection passed. All providers mocked.');
  } finally {global.fetch=nativeFetch;await db.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
