// Loopback only, with a disposable database. No live credentials or sending adapters.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {json, readJsonBody} = require("../api/booking/_shared");
const fixture = require("./visit-clock-preview-store");
const {effective} = require("../api/crm/_visit-pricing");
const {buildMessages} = require("../api/crm/_visit-messages");
const {buildCleanerPdf} = require("../api/booking/_cleaner-pdf");
const port = Number(process.env.PREVIEW_PORT || 4377);
const origin = "http://127.0.0.1:" + port;
const files = new Set(["visit-quote.html","visit-quote.js","visit-quote.css","visit-customer.js","assets/visit-living-room.svg","booking-moving-kitchens.js","booking-conditions.js",
  "book-now.js","visit-answers.js","assets/iman-logo-icon-96.png","assets/iman-crm-icon-192.png",
  "staff-checklist.html","staff-checklist.css","staff-checklist.js","staff-desk.html","staff-desk.css","staff-media.js","staff-desk.js"]);
for (const kind of Object.keys(require("../booking-conditions").definitions)) {
  for (const level of require("../booking-conditions").choicesFor(kind)) {
    if (level.photo) files.add(level.photo.slice(2) + "-thumb.jpg");
  }
}
const types = {".html":"text/html", ".js":"application/javascript", ".css":"text/css", ".jpg":"image/jpeg", ".png":"image/png", ".svg":"image/svg+xml"};
async function start() {
  const {staff,service,sent,bookings,reset,acknowledgments,work,store,pg} = await fixture();
  const current = async id => effective(bookings.get(id),await store.find("booking_id",id));
  await reset("sample-review");
  await reset("sample-discount");
  if (process.env.PREVIEW_CHECKLIST === "1") {
    const {randomUUID} = require("node:crypto");
    await work("sample-deep",{action:"clock_in",id:randomUUID()});
  }
  const server = http.createServer(async (req,res) => {
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Frame-Options","DENY");
    res.setHeader("Referrer-Policy","no-referrer");
    try {
      if (req.headers.host !== origin.slice(7) || (req.headers.origin && req.headers.origin !== origin)) return json(res,403,{error:"Local preview only"});
      const url = new URL(req.url,origin);
      if (["/","/visit-quote.html"].includes(url.pathname) && !url.searchParams.has("taskId")) {
        res.writeHead(302, {Location:"/?taskId=sample-deep"});
        return res.end();
      }
      const id = url.searchParams.get("taskId") || "sample-deep";
      if (!bookings.has(id)) return json(res,404,{error:"Unknown demo visit"});
      const filename = url.pathname === "/staff-desk" ? "staff-desk.html" : url.pathname.slice(1) || "visit-quote.html";
      if (files.has(filename)) {
        if (filename === "staff-checklist.html") res.setHeader("X-Frame-Options","SAMEORIGIN");
        res.setHeader("Content-Type",types[path.extname(filename)]);
        const file = fs.readFileSync(path.join(__dirname,"..",filename));
        if (filename === "staff-desk.html") return res.end(file.toString()
          .replace('<link rel="manifest" href="/staff-desk.webmanifest">','<script src="/preview-clock.js"></script>')
          .replace('<main id="desk" hidden>', '<main id="desk" hidden><p>Local preview · Sample visits only · <button id="resetClocks">Reset samples</button></p>'));
        if (filename === "staff-checklist.html" && process.env.PREVIEW_CHECKLIST === "1") {
          return res.end(file.toString().replace("<head>",'<head><script>sessionStorage.setItem("iman.staff.employeeId","IMAN-000001")</script>'));
        }
        if (filename !== "visit-quote.html") return res.end(file);
        return res.end(file.toString().replace("<body>",'<body><div id="demo"></div><script defer src="/preview.js"></script>'));
      }
      if (filename === "preview-clock.js") {
        res.setHeader("Content-Type","application/javascript");
        return res.end('(' + previewClock.toString() + ')()');
      }
      if (filename === "preview.js") {
        res.setHeader("Content-Type","application/javascript");
        return res.end('(' + previewBar.toString() + ')()');
      }
      const body = req.method === "POST" ? await readJsonBody(req) : null;
      if (filename === "reset" && body) { await reset(id); return json(res,200,{}); }
      if (filename === "customer") {
        if (!sent.has(id) && ["sample-review","sample-discount"].includes(id)) await reset(id);
        const item = sent.get(id);
        res.writeHead(302, {Location:"/?taskId=" + id + (item ? "&view=customer#" + item.token : "")});
        return res.end();
      }
      if (filename === "sample-message") {
        const {message,token} = sent.get(id) || {};
        return json(res,200,{message,token,acknowledged:acknowledgments.has(id)});
      }
      if (filename === "messages" && sent.has(id)) {
        const {token} = sent.get(id);
        const link = origin + "/?taskId=" + id + "&view=customer#" + token;
        res.setHeader("Content-Type","text/html; charset=utf-8");
        return res.end(messagePreview(buildMessages(link,bookings.get(id).client_name),link));
      }
      if (filename === "sample-acknowledgment" && acknowledgments.has(id)) {
        res.setHeader("Content-Type","text/html; charset=utf-8");
        return res.end(messagePreview(acknowledgments.get(id)));
      }
      if (filename === "api/crm/staff-desk") {
        switch (url.searchParams.get("operation")) {
          case "plan-decisions": {
            const {rows:decisions} = await pg.query('select booking_id as "taskId",status,decided_at as "decidedAt" from staff_desk_plan_decisions');
            return json(res,200,{decisions});
          }
          case "tasks": {
            const rows = [];
            for (const key of bookings.keys()) {
              const b = await current(key);
              rows.push({id:b.id, clientName:b.client_name, address:b.address, schedule:b.schedule,
                serviceLabel:b.service_label + (key === "sample-discount" ? " · Discount" : key === "sample-review" ? " · Revision" : ""),
                durationMinutes:Math.round(b.estimate.teamHours*60)});
            }
            return json(res,200,{employeeId:"IMAN-000001",role:"employee",isShiftLeader:true,bookings:rows,quotes:[]});
          }
          case "visit-work": return json(res,200,await work(id,body));
          case "visit-quote": return json(res,200,await staff(id,body));
          case "visit-pdf": {
            const b = await current(id);
            res.setHeader("Content-Type","application/pdf");
            return res.end(await buildCleanerPdf(b,b.schedule));
          }
          default: return json(res,404,{error:"Preview only"});
        }
      }
      if (filename === "api/booking/visit-quote") return json(res,200,await service.customer(body));
      return json(res,404,{error:"Preview only"});
    } catch (e) { return json(res,e.statusCode || 409,{error:e.message}); }
  });
  server.listen(port,"127.0.0.1",() => console.log("Sample quote check at " + origin));
}
function messagePreview({subject,sms,html},link) {
  const escape = value => value.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
  const body = html.match(/<body[^>]*>([\s\S]*)<\/body>/)[1];
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Walkthrough messages · IMAN preview</title>
  <style>
  *{box-sizing:border-box} body{font:16px/1.5 Arial,sans-serif;color:#28494e;background:#f4f8f7;margin:0}
  header{padding:14px;background:#073f49;color:white;text-align:center;font-size:14px}
  main{max-width:1090px;margin:auto;padding:30px 4%;display:grid;grid-template-columns:2fr 3fr;gap:5%}
  h2{font-size:20px;color:#073f49;margin:0 0 5px} .from{font-size:14px} a{color:#006873}
  article{white-space:pre-line;overflow-wrap:anywhere;background:#e3ecea;padding:18px;border-radius:22px 22px 22px 4px;margin-top:20px}
  @media(max-width:760px){main{display:block;padding:22px 4%}section+section{margin-top:30px}section>div{padding-inline:0!important}}
  </style><header>IMAN · Local preview &nbsp; / &nbsp; No messages or payments will be sent</header>
  ${sms ? `<main><section><h2>Text message</h2><span class="from">IMAN Cleaning</span>
  <article>${link ? sms.split(link).map(escape).join('<a href="' + escape(link) + '">Open sample review link</a>') : escape(sms)}</article></section>` :
    '<main style="display:block;max-width:660px">'}
  <section><h2>Email</h2><span class="from">${escape(subject)}</span>${body}</section></main></html>`;
}
function previewClock() {
  sessionStorage.setItem("iman.staff.employeeId","IMAN-000001");
  window.addEventListener("DOMContentLoaded", () => {
    document.getElementById("resetClocks").onclick = async () => {
      const tasks = await (await fetch("/api/crm/staff-desk?operation=tasks")).json();
      for (const b of tasks.bookings) await fetch("/reset?taskId=" + b.id,{method:"POST",body:"{}"});
      location.replace("/staff-desk?taskId=sample-deep&visit=1");
    };
  });
}
function previewBar() {
  const id = new URLSearchParams(location.search).get("taskId") || "sample-deep";
  const q = "?taskId=" + encodeURIComponent(id);
  const demo = document.getElementById("demo");
  demo.className = "preview";
  demo.innerHTML = '<div class="wrap"><strong>Local preview · Simulated payments and emails</strong><select aria-label="Sample visit">' +
    '<option value="sample-deep">Deep cleaning</option><option value="sample-review">Example revision</option>' +
    '<option value="sample-discount">5% discount</option>' +
    '<option value="sample-move">Moving</option><option value="sample-recurring">Two floors</option>' +
    '<option value="sample-post">Post-construction</option></select><a id="switch" hidden></a><a id="messages" hidden target="_blank">Preview text and email</a><a id="sample-acknowledgment" hidden target="_blank">Preview confirmation text and email</a><button>Reset</button></div>';
  const select = demo.querySelector("select");
  if (location.hash) {
    const tools = document.createElement("details");
    tools.innerHTML = "<summary>Local preview · Simulated payments and emails</summary>";
    demo.querySelector("strong").remove();
    tools.append(demo.firstElementChild);
    demo.append(tools);
  }
  select.value = id;
  select.onchange = () => location.assign("/?taskId=" + select.value);
  demo.querySelector("button").onclick = async () => {
    await fetch("/reset" + q, {method:"POST",body:"{}"});
    if (location.hash || location.search !== q) location.replace("/" + q);
    else location.reload();
  };
  async function update() {
    const item = await (await fetch("/sample-message" + q)).json();
    const link = document.getElementById("switch");
    const acknowledgment = document.getElementById("sample-acknowledgment");
    const messages = document.getElementById("messages");
    messages.hidden = !item.token;
    messages.href = "/messages" + q;
    acknowledgment.hidden = !item.acknowledged;
    acknowledgment.href = "/sample-acknowledgment" + q;
    if (location.hash || item.token) {
      link.hidden = false;
      link.href = "/" + q + (location.hash ? "" : "&view=customer#" + item.token);
      link.textContent = location.hash ? "Cleaner view" : "Open customer preview →";

    }
  }
  update();
  new MutationObserver(update).observe(document.getElementById("main"),{childList:true});
}
start().catch(e => {console.error(e);process.exitCode=1;});
