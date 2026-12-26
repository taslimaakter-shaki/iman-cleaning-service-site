// Offline fixture. Only the production renderers are used, never a mail client.
const fs = require("node:fs");
const path = require("node:path");
const { build,review } = require("../api/crm/_completion");
const { data } = require("../api/booking/_work-summary");
const { buildFinalPaymentReceiptPdf } = require("../api/booking/_final-payment-receipt-pdf");
const { buildCompletionReceiptEmail } = require("../api/booking/_completion-receipt");

function sample() {
  const booking = require("./visit-quote-sample")();
  Object.assign(booking,{id:"BK-SAMPLE-1042",status:"Completed",client_name:"Avery R"});
  const estimate = booking.estimate;
  estimate.orderNumber = "1042";
  const payment = estimate.payment;
  const paidAt = "2030-04-15T16:24:00Z";
  Object.assign(payment,{paymentType:"deposit_25",status:"paid",depositCents:payment.paidCents,
    remainingCents:0,paidCents:payment.totalCents,completedPaymentAt:paidAt,
    remaining:{status:"captured",amountCents:payment.totalCents-payment.paidCents,
      capturedAt:paidAt,cardBrand:"visa",cardLast4:"4242"}});
  const scope = build(booking);
  const answers = {};
  for (const room of scope.sections) for (const group of room.groups)
    for (const task of group.tasks) answers[task.id]="complete";
  const kitchen = scope.sections[0];
  for (const group of kitchen.groups.slice(0,2)) answers[group.tasks[0].id]="incomplete";
  const reasons = {[kitchen.id]:"The kitchen counter and stovetop were covered for repairs. We left the protective covering in place at your request."};
  const completion = {...scope,...review(scope.sections,answers,reasons,true),customerSummary:true,
    submittedAt:"2030-04-15T16:14:00Z",employeeName:"Private staff name",employeeId:"IMAN-SAMPLE"};
  const events = [["clock_in","12:00"],["break_in","14:00"],["break_out","14:15"],["clock_out","16:15"]]
    .map(([action,hm])=>({action,at:"2030-04-15T"+hm+":00Z",actorId:"IMAN-SAMPLE"}));
  return {booking,row:{visit:1,phase:"done",completion,events}};
}

async function preview() {
  const {booking,row} = sample();
  const invoice = await buildFinalPaymentReceiptPdf({booking});
  const report = await require("../api/booking/_work-summary-pdf").build(data(booking,[row]));
  const email = buildCompletionReceiptEmail(booking,invoice,report);
  const dir = path.resolve("output/pdf");
  fs.mkdirSync(dir,{recursive:true});
  const save = (name,value) => fs.writeFileSync(path.join(dir,name),value);
  const invoiceName = "IMAN-Final-Paid-Invoice-Preview.pdf";
  const reportName = "IMAN-Cleaning-Work-Summary-Preview.pdf";
  save(invoiceName,invoice);
  save(reportName,report);
  const header = [
    '<header style="max-width:590px;margin:auto;padding:24px 18px 0">',
    '<div style="color:#45686b;font-size:13px;font-weight:bold;letter-spacing:1.3px">EMAIL PREVIEW &nbsp; / &nbsp; SAMPLE BOOKING</div>',
    '<h1 style="font-size:23px;line-height:1.25;margin:8px 0 15px">'+email.subject+'</h1>',
    '<nav style="display:flex;gap:10px;flex-wrap:wrap">',
    ...[[invoiceName,"Final paid invoice"],[reportName,"Work summary"]].map(([file,label])=>
      '<a style="padding:9px 14px;border-radius:9px;background:#fff;border:1px solid #bdd6d2;color:#076775;font-weight:bold;font-size:14px;text-decoration:none" href="'+file+'">'+label+' &nbsp; · &nbsp; PDF</a>'),
    '</nav></header>'
  ].join("");
  save("IMAN-Final-Email-Preview.html",email.html.replace("</head>","<title>"+email.subject+"</title></head>")
    .replace(/<body[^>]*>/,tag=>tag+header));
}
if (require.main===module) preview().catch(error=>{console.error(error);process.exitCode=1;});
module.exports = {sample};
