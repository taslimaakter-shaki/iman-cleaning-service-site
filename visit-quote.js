(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const main = $("main"), dialog = $("edit"), params = new URLSearchParams(location.search);
  const native = window.webkit?.messageHandlers?.visitQuote;
  const token = location.hash.slice(1);
  const customer = !!token;
  const taskId = params.get("taskId"), visit = params.get("visit") || "1";
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const money = cents => (cents / 100).toLocaleString("en-US",{style:"currency", currency:"USD"});
  const duration = min => [min >= 60 && Math.floor(min/60) + (min < 120 ? " hour" : " hours"), min % 60 && min % 60 + " min"].filter(Boolean).join(" ");
  const diff = (value, format) => value === 0 ? "" : (value > 0 ? "+" : "−") + format(Math.abs(value));
  const labels = {matched:"Everything matches", pending:"Waiting for the customer", processing:"Checking card authorization", approved:"Revised quote approved",
    kept:"Original quote kept", expired:"Request expired"};
  const stages = ["Home details", "Extras & conditions", "Review"];
  let record, original, model, edits = {}, verified = new Set(), stage = 0, revision = 0;
  let waiting = false, error = "", busy = false, timer, hideNotice;
  if (!customer) {
    $("brand").textContent = "Staff Desk";
    $("back").hidden = !!native;
    if (document.referrer && new URL(document.referrer).origin === location.origin && history.length > 1) {
      $("back").onclick = e => { e.preventDefault(); history.back(); };
    }
  } else main.classList.add("customer");

  async function api(payload) {
    if (native && !customer) {
      const response = JSON.parse(await native.postMessage(JSON.stringify(payload || {})));
      if (response.error) throw Error(response.error);
      return response;
    }
    const url = customer ? "/api/booking/visit-quote" : "/api/crm/staff-desk?" + new URLSearchParams({operation:"visit-quote",taskId,visit});
    const headers = {"Content-Type":"application/json"};
    if (customer) payload = { ...payload, token };
    else {
      headers["X-Staff-Desk"] = "web";
      headers["X-Employee-Id"] = sessionStorage.getItem("iman.staff.employeeId") || "";
    }
    const result = await fetch(url, { method:payload ? "POST" : "GET", cache:"no-store", redirect:"error", credentials:customer ? "omit" : "same-origin",
      headers, body:payload ? JSON.stringify(payload) : undefined });
    const data = await result.json();
    if (!result.ok) throw Error(data.error || "Please refresh and try again.");
    return data;
  }

  function tell(message) {
    $("notice").textContent = message;
    $("notice").hidden = false;
    clearTimeout(hideNotice);
    hideNotice = setTimeout(() => $("notice").hidden = true, 6500);
  }
  function info() {
    const [first, ...others] = record.sections;
    const fields = Object.fromEntries(first.rows);
    const line = s => '<dl>' + s.rows.map(([key,val]) => '<div><dt>' + esc(key) + '</dt><dd>' + esc(val) + '</dd></div>').join("") + '</dl>';
    return '<div class="context"><b>' + esc(fields.Customer) + '</b><span class="service">' + esc(fields.Service) + '</span>' +
      '<p>' + esc(fields["Service date"]) + ' · ' + esc(fields["Estimated arrival time"]) + '</p>' +
      '<p>' + esc(fields["Service address"]) + '</p></div>' +
      '<details><summary>Customer information &amp; prescreening</summary>' + line(first) +
      others.filter(s => s.title.startsWith("Eligibility")).map(line).join("") + '</details>' +
      others.filter(s => !s.title.startsWith("Eligibility")).map(s =>
        '<div class="instructions"><b>' + esc(s.title) + '</b>' + s.rows.map(([,v]) => '<p>' + esc(v) + '</p>').join("") + '</div>').join("");
  }
  function breakdown(title, q) {
    const line = (key, amount) => '<div class="line"><span>' + esc(key) + '</span><strong>' + money(amount) + '</strong></div>';
    return '<details><summary>' + title + ' price breakdown</summary>' + q.items.map(i => line(i.label,i.cents)).join("") +
      line("Subtotal", q.subtotal) + (q.discount ? line("Discounts", -q.discount) : "") + line("Sales tax", q.tax) +
      line("Total", q.total) + '</details>';
  }
  function quote() {
    const {original:a, revised:b} = record.comparison;
    const valid = !waiting && !error && !model?.errors.length;
    const cell = (title, q) => '<div><small>' + title + '</small><b>' + (q ? money(q.total) : "—") + '</b><small>' +
      (q ? duration(q.minutes) : waiting ? "Updating…" : "Incomplete") + '</small></div>';
    const delta = [diff(b.total - a.total, money), diff(b.minutes - a.minutes, duration)].filter(Boolean).join(" · ");
    return '<h2>Quote comparison</h2><div class="summary">' + cell("Original", a) + cell("Revised", valid ? b : null) +
      '</div>' + (valid ? '<div class="delta">' + (delta || "Same price and work time") + '</div>' : '') +
      '<small>Work time for a team of ' + esc(a.cleaners) + ' · Totals include tax and applicable discounts.</small>' +
      breakdown("Original",a) + (valid ? breakdown("Revised",b) : "");
  }
  function changes() {
    const { original, revised } = record.comparison;
    const final = record.status === "approved" ? revised : original;
    const prices = ["pending","processing"].includes(record.status) && original.total !== revised.total
      ? money(original.total) + ' → ' + money(revised.total) : money(final.total);
    const delta = customer ? '<div class="summary"><div><small>Price change</small><b>' +
      (diff(revised.total - original.total, money) || 'No change') + '</b></div><div><small>Work time change</small><b>' +
      (diff(revised.minutes - original.minutes, duration) || 'No change') + '</b></div></div>' +
      '<div class="customer-total"><small>Total including tax and applicable discounts</small><b>' + prices + '</b></div>' : '';
    return '<h2>What changed</h2>' + delta + (record.comparison.changes.map(c =>
      '<div class="diff"><h3>' + esc(c.label) + '</h3><span>' + esc(c.before) + '</span> → <b>' + esc(c.after) + '</b></div>').join("") ||
      '<p>All answers match the original quote.</p>');
  }
  function status() {
    const state = record.status, pending = state === "pending";
    if (customer && pending) return "";
    const change = record.comparison.revised.total - record.comparison.original.total;
    const payment = record.plan === "hold" ? "We placed a temporary hold of " + money(change) +
      " on your saved card. We’ll collect it when the visit is complete." :
      record.plan === "reduce" ? "We reduced your remaining balance by " + money(-change) + "." :
      record.plan === "same" ? "Your payment amount is unchanged." : "";
    const text = {
      processing:customer ? "We’re checking the hold with your bank. Your original plan stays in place until we confirm approval." :
        "Wait for approval before doing any extra work. Keep the original scope and time for now.",
      pending: (record.delivery === "failed" ? "Delivery failed. Contact the office. " : record.delivery === "sending" ? "Sending the review link. " :
          "Review link sent by " + (record.delivery === "email" ? "email. " : "text. ")) + "Keep the original scope and time until the customer approves.",
      matched:"No changes were sent to the customer.",
      approved:customer ? "Your team will follow the revised plan for " + duration(record.comparison.revised.minutes) + ". " + payment +
        (record.invoiceSent ? " We emailed your updated invoice." : "") :
        "Use the revised scope and work time for this visit.",
      kept:"The original price and work time stay in place. Focus on the customer's priorities.",
      expired:"No extra work was approved. The original price and work time stay in place."
    }[state];
    return '<div class="alert ' + (pending || state === "processing" ? '' : 'good') + '">' + (customer ? "" : '<h3>' + esc(labels[state]) + '</h3>') +
      esc(text) + (pending ? '<br>Respond by ' + esc(new Date(record.expiresAt).toLocaleString("en-US",
        {timeZone:"America/New_York",hour:"numeric",minute:"2-digit",month:"short",day:"numeric"})) + ' New York time.' : '') + '</div>' +
      (customer && state === "processing" ? '<button id="check">Check payment status</button>' : '') +
      (record.priorities ? '<div class="instructions"><b>Customer priorities</b><p>' + esc(record.priorities) + '</p></div>' : '');
  }
  function savedAnswers() {
    const saved = record.status === "approved" ? model : original;
    let group;
    return '<details><summary>View all ' + (saved === original ? "original" : "approved") + ' answers</summary>' +
      saved.fields.map(f => {
        const heading = group === f.group ? "" : '<h3 class="group">' + esc(f.group) + '</h3>';
        group = f.group;
        return heading + '<div class="line"><span>' + esc(f.label) + '</span><b>' + esc(f.display) + '</b></div>';
      }).join("") + '</details>';
  }
  function actions() {
    const review = stage === 2, changed = !!record.comparison.changes.length;
    const problem = error || (model.errors.length ? "Complete the highlighted answers. " + model.errors[0] : "");
    const disabled = waiting || busy || problem;
    const label = stage === 0 ? "Extras & conditions →" : stage === 1 ? "Review quote →" :
      changed ? "Send to customer" : "Confirm everything matches";
    return '<div class="actions stack">' + (problem ? '<div class="alert">' + esc(problem) + '</div>' : "") +
      (review ? '<small>' + (changed ? 'Send a secure link for customer approval. This does not charge a card.' :
        'Save this check without sending a customer message.') + '</small>' : '') +
      '<button class="primary" id="next" ' + ((review || stage === 1 ? disabled : busy) ? 'disabled' : '') + '>' +
      (busy ? 'Saving…' : label) + '</button>' +
      (!review && !changed && !disabled ? '<button id="matches">Everything matches</button>' : '') +
      (!review && changed ? '<button id="reset">Restore original answers</button>' : '') +
      (review ? '<button id="return" ' + (busy ? 'disabled' : '') + '>Back to answers</button>' : '') +
      (!review ? '<small>' + verified.size + ' of ' + model.fields.length + ' answers checked</small>' : '') + '</div>';
  }
  function fields() {
    let group;
    return '<h2>' + stages[stage] + '</h2><p class="intro">Check a matching answer or tap its value to change it.</p>' +
      model.fields.filter(f => f.stage === stage).map(f => {
        const old = original.fields.find(x => x.id === f.id);
        const changed = old?.display !== f.display;
        const checked = verified.has(f.id);
        const heading = f.group !== group ? '<h3 class="group">' + esc(f.group) + '</h3>' : '';
        group = f.group;
        return heading + '<div class="row"><button class="check ' + (checked ? 'verified' : '') +
          '" data-check="' + esc(f.id) + '" aria-label="Check ' + esc(f.label) + '" aria-pressed="' + checked + '" ' +
          (!f.valid ? "disabled" : "") + '>' + (checked ? '✓' : '') + '</button><div class="label">' + esc(f.label) +
          (changed ? '<small>' + (old ? "Originally " + esc(old.display) : "New answer") + '</small>' : '') +
          '</div><button class="value ' + (changed || !f.valid ? "changed" : "") + '" data-field="' + esc(f.id) +
          '" aria-label="Edit ' + esc(f.label + ", " + f.display) + '">' + esc(f.display) + '</button></div>';
      }).join("");
  }
  function mobilePrice() {
    const {original:a, revised:b} = record.comparison;
    const fmt = q => money(q.total) + " · " + duration(q.minutes);
    return '<button class="mini" id="jump" aria-label="Go to price comparison">' +
      '<span>Original <b>' + fmt(a) + '</b></span><span>Revised <b>' +
      (waiting ? "Updating…" : error || model.errors.length ? "Check answers" : fmt(b)) + '</b></span></button>';
  }
  function renderStaff() {
    const draft = record.status === "draft";
    const tabs = stages.map((label, i) => '<button data-stage="' + i + '"' + (i === stage ? ' aria-current="step"' : '') +
      (busy || (i === 2 && (waiting || error || model.errors.length)) ? " disabled" : "") + '>' + label + '</button>').join("");
    main.innerHTML = '<div class="eyebrow">Cleaning visit</div><h1>Verify quote</h1><div class="grid"><div>' +
      '<section class="card">' + info() + (draft ? "" : status()) + '</section>' +
      (draft ? '<nav class="tabs" aria-label="Check quote">' + tabs + (stage < 2 ? mobilePrice() : "") + '</nav>' : '') +
      '<section id="answers" class="card">' + (draft && stage !== 2 ? fields() : changes() + (draft ? "" : savedAnswers())) +
      '</section></div><aside><section class="card" id="totals" aria-live="polite">' + quote() +
      (draft ? actions() : "") + '</section></aside></div>';
  }
  function approval() {
    const {revised,original,grease} = record.comparison;
    const change = revised.total - original.total;
    if (record.plan === "declined") return '<div role="alert" class="alert">Your bank didn’t authorize the extra amount. Your original booking still applies. Contact IMAN to change it.</div>';
    if (!record.plan) return '<div class="alert">Open the latest quote preview to review the payment terms.</div>';
    if (record.plan === "office") return '<div class="alert">Please contact IMAN to arrange this change. Your original booking still applies.</div>';
    const terms = record.plan === "hold" ? 'Approving places a temporary hold of <strong>' +
      money(change) + '</strong> on your saved card. We’ll collect it when the visit is complete.' :
      record.plan === "reduce" ? 'Approving reduces your remaining balance by <strong>' + money(-change) + '</strong>.' :
      "Your payment amount stays the same.";
    return (grease ? '<div class="alert">Grease removal may reveal discoloration or affect the color, sheen or finish of painted, aged or delicate surfaces. Complete removal without affecting these finishes cannot be guaranteed.<p><label><input id="grease" type="checkbox"> I understand the risks of grease removal.</label></p></div>' : '') +
      '<div id="terms"><strong>' + duration(revised.minutes) + ' of work</strong><p>' + terms + '</p></div>' +
      '<button class="primary" aria-describedby="terms" id="approve">Approve revised quote · ' + money(revised.total) + '</button>';
  }
  function renderCustomer() {
    const pending = record.status === "pending";
    main.innerHTML = '<div class="eyebrow">' + esc(record.service) + '</div><h1>' +
      (pending ? "Review your cleaning quote" : esc(labels[record.status])) + '</h1>' + status() +
      '<div class="grid"><div><section class="card">' + changes() +
      '</section></div>' + (pending ? '<section class="card"><h2>Choose your plan</h2><div class="stack">' +
      approval() + '</div>' +
      '<div class="actions stack"><label for="priorities">If you keep the original time, what should we prioritize?</label>' +
      '<textarea id="priorities" rows="3" maxlength="600" placeholder="Optional, for example, kitchen first"></textarea>' +
      '<button id="keep">Keep original · ' + money(record.comparison.original.total) + '</button>' +
      '<small>The team will focus on your priorities within the original ' + duration(record.comparison.original.minutes) +
      '. Some tasks may remain unfinished.</small></div></section>' : '') + '</div>';
  }
  function render() {
    main.setAttribute("aria-busy","false");
    if (customer) renderCustomer(); else renderStaff();
  }
  function edit(f) {
    const options = f.options?.map((o,i) => '<button type="button" class="choice" data-option="' + i +
      '" aria-pressed="' + (o.value === f.answer) + '">' + (o.photo ? '<img alt="" src="' + esc(o.photo) + '-thumb.jpg">' : '') +
      '<span>' + esc(o.label) + (o.description ? '<small>' + esc(o.description) + '</small>' : '') + '</span></button>').join("");
    dialog.innerHTML = '<div class="between"><span class="eyebrow">' + esc(f.group) + '</span><button id="cancel">Cancel</button></div>' +
      '<h2 id="question">' + esc(f.question) + '</h2>' + (f.helper ? '<p>' + esc(f.helper) + '</p>' : '') +
      '<div class="stack">' + (options || '<form><input aria-labelledby="question" required ' +
        (f.type === "number" ? 'type="number" inputmode="numeric" min="' + f.min + '" max="' + f.max + '"' : 'maxlength="80"') +
        ' value="' + esc(f.answer) + '"><button class="primary">Save answer</button></form>') + '</div>';
    $("cancel").onclick = () => dialog.close();
    dialog.querySelectorAll("[data-option]").forEach(b => b.onclick = () => apply(f,f.options[b.dataset.option].value));
    const form = dialog.querySelector("form");
    if (form) form.onsubmit = e => { e.preventDefault(); apply(f, form.querySelector("input").value.trim()); };
    dialog.showModal();
    if (form) { form.querySelector("input").focus(); form.querySelector("input").select(); }
  }
  function apply(f, value) {
    dialog.close();
    const old = model;
    edits[f.id] = value;
    model = VisitAnswers.build(record.seed, edits);
    const visible = new Set(model.fields.map(item => item.id));
    for (const key of Object.keys(edits)) if (!visible.has(key)) delete edits[key];
    for (const key of verified) if (!visible.has(key)) verified.delete(key);
    for (const item of model.fields) {
      if (old.fields.find(x => x.id === item.id)?.display !== item.display) verified.delete(item.id);
    }
    if (model.fields.some(item => item.id === f.id && item.valid)) verified.add(f.id);
    recalculate();
  }
  function recalculate() {
    const id = ++revision;
    clearTimeout(timer);
    waiting = !model.errors.length;
    error = "";
    renderStaff();
    if (!waiting) return;
    timer = setTimeout(async () => {
      try {
        const result = await api({action:"calculate", version:record.version, edits});
        if (revision !== id) return;
        Object.assign(record, result);
      } catch (e) { if (revision === id) error = e.message; }
      if (revision === id) { waiting = false; renderStaff(); }
    }, 180);
  }
  function go(next) {
    stage = next;
    renderStaff();
    document.querySelector(".tabs").scrollIntoView({block:"start"});
  }
  async function save(action) {
    if (busy) return;
    const payload = customer ? {action, priorities:$("priorities")?.value, grease:!!$("grease")?.checked,
      authorizeHold:action === "approved" && record.plan === "hold"} :
      {action, version:record.version, edits, digest:record.digest};
    if (action === "approved" && $("grease") && !payload.grease) {
      $("grease").focus();
      return tell("Please acknowledge the grease removal notice first.");
    }
    $("notice").hidden = true;
    busy = true;
    const button = customer && $(action === "approved" ? "approve" : action);
    const label = button?.textContent;
    if (button) button.textContent = action === "approved" && payload.authorizeHold ? "Checking card…" : "Please wait…";
    main.querySelectorAll("button").forEach(b => b.disabled = true);
    try {
      const result = await api(payload);
      Object.assign(record,result);
      if (!customer) model = VisitAnswers.build(record.seed, record.edits || {});
      window.scrollTo(0,0);
      render();
    } catch (e) {
      if (button) button.textContent = label;
      if (customer && action === "approved") await load();
      tell(e.message);
      main.querySelectorAll("button").forEach(b => b.disabled = false);
    } finally { busy = false; }
  }
  main.onclick = event => {
    const b = event.target.closest("button");
    if (!b || busy) return;
    if (customer) {
      if (b.id === "check") save("check");
      if (b.id === "approve") save("approved");
      if (b.id === "keep") save("kept");
      return;
    }
    if (record.status !== "draft") return;
    if (b.dataset.field) return edit(model.fields.find(f => f.id === b.dataset.field));
    if (b.dataset.check) {
      const id = b.dataset.check;
      if (verified.has(id)) verified.delete(id); else verified.add(id);
      return renderStaff();
    }
    if (b.id === "jump") return $("totals").scrollIntoView({block:"start"});
    if (b.dataset.stage) return go(Number(b.dataset.stage));
    if (b.id === "matches") { verified = new Set(model.fields.map(f => f.id)); return go(2); }
    if (b.id === "return") return go(1);
    if (b.id === "reset") { edits = {}; verified.clear(); model = original; return recalculate(); }
    if (b.id === "next") {
      const missing = model.fields.find(f => !f.valid && f.stage === stage);
      if (missing) return edit(missing);
      return stage < 2 ? go(stage + 1) : save("confirm");
    }
  };
  async function load() {
    try {
      record = await api(customer ? {action:"view"} : null);
      if (!customer) {
        original = VisitAnswers.build(record.seed);
        edits = record.edits || {};
        model = VisitAnswers.build(record.seed,edits);
      }
      render();
    } catch (e) {
      main.innerHTML = '<h1>Quote unavailable</h1><p>' + esc(e.message) + '</p><button id="retry">Try again</button>';
      $("retry").onclick = load;
    }
  }
  setInterval(() => {
    if (!document.hidden && !busy && (record?.status === "processing" || (!customer && record?.status === "pending"))) load();
  }, 12000);
  window.addEventListener("pageshow", e => { if (e.persisted) load(); });
  load();
})();
