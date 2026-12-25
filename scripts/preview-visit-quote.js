// Loopback only, with a disposable database. No live credentials or sending adapters.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const {json, readJsonBody} = require("../api/booking/_shared");
const fixture = require("./visit-quote-preview-store");
const port = Number(process.env.PREVIEW_PORT || 4377);
const origin = "http://127.0.0.1:" + port;
const files = new Set(["visit-quote.html","visit-quote.js","visit-quote.css","booking-moving-kitchens.js","booking-conditions.js",
  "book-now.js","visit-answers.js","assets/iman-logo-icon-96.png","assets/iman-crm-icon-192.png"]);
for (const kind of Object.keys(require("../booking-conditions").definitions)) {
  for (const level of require("../booking-conditions").choicesFor(kind)) {
    if (level.photo) files.add(level.photo.slice(2) + "-thumb.jpg");
  }
}
const types = {".html":"text/html", ".js":"application/javascript", ".css":"text/css", ".jpg":"image/jpeg", ".png":"image/png"};
async function start() {
  const {staff,service,sent,bookings,reset,invoices} = await fixture();
  await reset("sample-review");
  await reset("sample-discount");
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
      const filename = url.pathname.slice(1) || "visit-quote.html";
      if (files.has(filename)) {
        res.setHeader("Content-Type",types[path.extname(filename)]);
        const file = fs.readFileSync(path.join(__dirname,"..",filename));
        if (filename !== "visit-quote.html") return res.end(file);
        return res.end(file.toString().replace("<body>",'<body><div id="demo"></div><script defer src="/preview.js"></script>'));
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
      if (filename === "sample-message") return json(res,200,{...sent.get(id),invoice:invoices.has(id)});
      if (filename === "sample-invoice" && invoices.has(id)) {
        res.setHeader("Content-Type","application/pdf");
        return res.end(invoices.get(id).pdf);
      }
      if (filename === "api/crm/staff-desk") return json(res,200,await staff(id,body));
      if (filename === "api/booking/visit-quote") return json(res,200,await service.customer(body));
      return json(res,404,{error:"Preview only"});
    } catch (e) { return json(res,e.statusCode || 409,{error:e.message}); }
  });
  server.listen(port,"127.0.0.1",() => console.log("Sample quote check at " + origin));
}
function previewBar() {
  const id = new URLSearchParams(location.search).get("taskId") || "sample-deep";
  const q = "?taskId=" + encodeURIComponent(id);
  const demo = document.getElementById("demo");
  const back = document.getElementById("back");
  back.removeAttribute("href");
  back.hidden = true;
  demo.className = "preview";
  demo.innerHTML = '<div class="wrap"><strong>Local preview · Simulated payments and emails</strong><select aria-label="Sample visit">' +
    '<option value="sample-deep">Deep cleaning</option><option value="sample-review">Example revision</option>' +
    '<option value="sample-discount">5% discount</option>' +
    '<option value="sample-move">Moving</option><option value="sample-recurring">Two floors</option>' +
    '<option value="sample-post">Post-construction</option></select><a id="switch" hidden></a><a id="sample-invoice" hidden target="_blank">Preview invoice</a><button>Reset</button></div>';
  const select = demo.querySelector("select");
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
    const invoice = document.getElementById("sample-invoice");
    invoice.hidden = !item.invoice;
    invoice.href = "/sample-invoice" + q;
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
