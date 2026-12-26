(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const page = $("page"), scroll = $("scroll"), primary = $("primary"), back = $("back");
  const native = window.webkit?.messageHandlers?.visitChecklist;
  const params = new URLSearchParams(location.search);
  const query = new URLSearchParams({operation:"visit-work",taskId:params.get("taskId"),visit:params.get("visit") || "1"});
  const paths = {
    back:"M20 12H4M11 5l-7 7 7 7", arrow:"M4 12h16m-7-7 7 7-7 7", right:"m9 6 6 6-6 6", down:"m6 9 6 6 6-6",
    close:"M6 6l12 12M6 18 18 6", check:"m4 12 5 5L20 6", clock:"M21 12a9 9 0 1 1-9-9 9 9 0 0 1 9 9M12 7v5l3 2",
    note:"M6 3h12q2 0 2 2v10l-6 6H6q-2 0-2-2V5q0-2 2-2Zm8 18v-6h6M8 8h8m-8 4h5",
    kitchens:"M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM3 9h18M7 6h.1M11 6h.1M16 6h1M7 13h10v5H7z",
    bedrooms:"M3 19V6q0-1 1-1h16q1 0 1 1v13M3 17h18M3 12h18M6 12V9h5v3m2 0V9h5v3",
    bath:"M2 12h20M3 12l1 5q.5 2 3 2h10q2.5 0 3-2l1-5M6 19v2m12-2v2M5 12V6a3 3 0 0 1 6 0M9 7h4",
    living:"M5 10V7q0-3 3-3h8q3 0 3 3v3M6 13v-1a2 2 0 0 0-4 0v4q0 3 3 3h14q3 0 3-3v-4a2 2 0 0 0-4 0v1H6ZM6 19v2m12-2v2",
    general:"M3 11l9-8 9 8v9H3zM10 20v-6h4v6"
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    const path = document.createElementNS(svg.namespaceURI,"path");
    for (const [k,v] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor",
      "stroke-width":"1.8","stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":"true"})) svg.setAttribute(k,v);
    path.setAttribute("d",paths[name] || paths.general);
    svg.append(path);
    return svg;
  }
  const node = (tag,cls,...children) => {
    const el = document.createElement(tag);
    el.className = cls;
    el.append(...children);
    return el;
  };
  const button = (cls,action,...children) => {
    const el = node("button",cls,...children);
    el.onclick = action;
    return el;
  };
  const groupTasks = section => section.groups.flatMap(group => group.tasks);
  const roomFor = new Map();
  let report, all, answers, reasons, room, expanded = new Set(), notesOpen = false, remainingOnly = false, mode = "home";
  let dirty = false, saving, timer, busy = false, progress = [];
  const warning = $("warning");
  const warn = (message,label,fn) => {
    warning.hidden = !message;
    warning.replaceChildren(message || "");
    if (fn) warning.append(button("",fn,label));
  };
  async function api(action) {
    const body = JSON.stringify({action,...(action === "checklist" ? {} : {version:report.version,answers,reasons})});
    let data;
    try {
      if (native) data = JSON.parse(await native.postMessage(body));
      else {
        const res = await fetch("/api/crm/staff-desk?" + query,{method:"POST",body,cache:"no-store",credentials:"same-origin",
          headers:{"Content-Type":"application/json","X-Staff-Desk":"web","X-Employee-Id":sessionStorage.getItem("iman.staff.employeeId") || ""}});
        data = await res.json();
        if (!res.ok && !data.error) throw Error();
      }
    } catch { throw Error("Couldn’t connect to Staff Desk. Check your connection."); }
    if (data.error || !data.version) throw Error(data.error || "Couldn’t load the checklist.");
    return data;
  }
  function saved() {
    $("saved").replaceChildren();
    if (!report || report.submittedAt) return;
    if (dirty || saving) $("saved").append("Saving…");
    else $("saved").append(icon("check"),"Saved");
  }
  // One in-flight save per visit. While it runs, keep edits in memory and
  // advance the server version before sending the latest set of answers.
  async function flush() {
    clearTimeout(timer);
    if (saving) return saving;
    if (!dirty) return true;
    saving = (async () => {
      try {
        while (dirty) {
          dirty = false;
          report.version = (await api("save_checklist")).version;
        }
        warn();
        return true;
      } catch (err) {
        dirty = true;
        $("saved").textContent = "Unsaved";
        warn(err.message,"Retry",flush);
        return false;
      } finally {
        saving = null;
        if (!dirty) saved();
      }
    })();
    return saving;
  }
  let undoTimer;
  function clearUndo() {
    clearTimeout(undoTimer);
    $("undo").hidden = true;
    $("undo").replaceChildren();
  }
  function changed() {
    clearUndo();
    dirty = true;
    saved();
    clearTimeout(timer);
    timer = setTimeout(flush,550);
  }
  function lock(value) {
    busy = value;
    $("roomReason").inert = $("undo").inert = page.inert = back.disabled = $("close").disabled = primary.disabled = value;
  }
  async function dismiss() {
    if (busy) return;
    lock(true);
    if (!await flush()) {
      lock(false);
      warn("Your edits haven’t saved. Close without these edits?", "Discard edits",leave);
      return;
    }
    leave();
  }
  function leave() {
    clearTimeout(timer);
    dirty = false;
    if (native) native.postMessage("close");
    else if (window.parent !== window) window.parent.postMessage("close-checklist",location.origin);
    else location.replace("/staff-desk?" + params);
  }
  $("close").append(icon("close"));
  $("close").onclick = dismiss;
  window.addEventListener("message",e => {
    if (e.source === parent && e.origin === location.origin && e.data === "dismiss-checklist") dismiss();
  });
  document.addEventListener("visibilitychange",() => { if (document.hidden) flush(); });
  window.addEventListener("pagehide",flush);
  const unfinished = task => answers[task.id] === "incomplete";
  const reviewed = task => answers[task.id] === "complete" ||
    (unfinished(task) && !!reasons[roomFor.get(task.id)]?.trim());
  function count(tasks) {
    const complete = tasks.filter(t => answers[t.id] === "complete").length;
    const left = tasks.filter(t => !reviewed(t)).length;
    return {complete,left,total:tasks.length,exceptions:tasks.filter(unfinished).length};
  }
  function filter(options,value,choose) {
    const el = node("div","filter");
    for (const [key,title] of options) {
      const item = button("",() => choose(key),title);
      item.setAttribute("aria-pressed",key === value);
      el.append(item);
    }
    return el;
  }
  // A bulk action affects only untouched tasks. It cannot erase a room note
  // or silently mark an explicitly unfinished task complete.
  function mark(tasks,status) {
    const marked = tasks.filter(t => !answers[t.id]);
    for (const t of marked) answers[t.id] = status;
    changed();
    render(true);
    const undo = button("",() => {
      for (const t of marked) delete answers[t.id];
      changed();
      render(true);
    },"Undo");
    $("undo").replaceChildren(marked.length + (marked.length === 1 ? " task" : " tasks") + " marked " + status,undo);
    $("undo").hidden = false;
    undoTimer = setTimeout(clearUndo,6000);
  }
  function bulk(title,tasks) {
    const el = button("bulk",() => mark(tasks,"complete"));
    const open = tasks.filter(t => !answers[t.id]).length;
    const full = count(tasks).complete === tasks.length;
    const text = open ? (tasks.some(unfinished) ? "Select rest" : "Select all") :
      full ? "All done" : "Incomplete";
    el.disabled = !open;
    el.classList.toggle("issue",!full);
    el.setAttribute("aria-label",text + " · " + title);
    const tag = node("span","",text);
    el.append(tag);
    return el;
  }
  function track(host,tasks) {
    const bar = node("span","");
    host.append(node("div","track",bar));
    progress.push(() => bar.style.width = (100 - count(tasks).left / tasks.length * 100) + "%");
  }
  function heading(title,tasks,open,kind) {
    const el = button("heading",open);
    if (kind) {
      const art = node("span","icon");
      el.append(art);
      progress.push(() => {
        const c = count(tasks);
        art.className = "icon" + (c.exceptions ? " issue" : !c.left ? " complete" : "");
        art.replaceChildren(icon(!c.left && !c.exceptions ? "check" : /Bathrooms$/.test(kind) ? "bath" :
          /Rooms|LivingDining/.test(kind) ? "living" : kind));
      });
    }
    const small = node("small","");
    progress.push(() => {
      const {total,left,exceptions} = count(tasks);
      small.className = exceptions ? "issue" : "";
      small.textContent = (total-left) + " of " + total + " reviewed" + (exceptions ? " · " + exceptions + " flagged" : "");
    });
    el.append(node("span","",title,small));
    return el;
  }
  function go(next,section,group) {
    clearUndo();
    mode = next;
    room = section;
    expanded = new Set(group ? [group] : []);
    render();
  }
  function home() {
    const total = count(all);
    const hero = node("section","hero",node("div","badge",icon("clock"),"Before clock-out"),
      node("h1","","Cleaning checklist"),node("p","",report.service),
      node("div","row",node("strong","",total.total-total.left + " of " + total.total + " tasks reviewed"),
        Math.round(100 * (total.total-total.left) / total.total) + "%"));
    track(hero,all);
    page.append(hero);
    if (report.instructions.length) {
      const toggle = button("",() => { notesOpen = !notesOpen; render(true); },icon("note"),"Customer notes & priorities",icon("down"));
      toggle.setAttribute("aria-expanded",notesOpen);
      const notes = node("div","instructions",toggle);
      if (notesOpen) for (const item of report.instructions) notes.append(node("p","",node("strong","",item.title),item.value));
      page.append(notes);
    }
    page.append(node("div","listTitle",node("h2","","Service areas"),
      filter([[false,"All"],[true,"To review"]],remainingOnly,value => { remainingOnly = value; render(true); })),
      node("p","hint","Select all or open a room to check individual tasks. Customers will see the checklist and your reasons."));
    for (const section of report.sections) {
      const tasks = groupTasks(section);
      if (remainingOnly && !count(tasks).left) continue;
      const name = heading(section.title,tasks,() => go("room",section),section.kind);
      page.append(node("section","card",node("div","line",name,bulk(section.title,tasks),icon("right"))));
    }
    if (!total.left && remainingOnly) page.append(node("p","loading","All tasks reviewed."));
  }
  function taskRow(task) {
    const input = node("input","");
    input.type = "checkbox";
    input.checked = answers[task.id] === "complete";
    const label = node("label","",input,task.label);
    const el = node("div","task" + (unfinished(task) ? " unfinished" : ""),label);
    el.id = "item-" + task.id;
    input.onchange = () => {
      answers[task.id] = input.checked ? "complete" : "incomplete";
      if (!groupTasks(room).some(unfinished)) delete reasons[room.id];
      changed();
      render(true);
      const target = $(el.id);
      target.querySelector("input").focus({preventScroll:true});
      target.scrollIntoView({block:"nearest"});
    };
    return el;
  }
  function roomReason(tasks) {
    const pending = tasks.filter(unfinished);
    if (!pending.length) return;
    const text = node("textarea","");
    text.value = reasons[room.id] || "";
    text.maxLength = 1000;
    text.placeholder = "Explain to the customer why the work was unfinished.";
    text.required = true;
    text.rows = 2;
    text.oninput = () => {
      reasons[room.id] = text.value;
      changed();
      update();
    };
    const title = node("span","",room.title + " · " + pending.length + " unfinished");
    const panel = $("roomReason");
    panel.hidden = false;
    panel.append(node("label","",node("span","row",title,node("small","","Reason required")),text));
  }
  function roomPage() {
    const tasks = groupTasks(room), label = node("p","");
    const head = node("div","roomTop",node("div","row",node("h1","",room.title),bulk(room.title,tasks)),label);
    progress.push(() => label.textContent = (tasks.length-count(tasks).left) + " of " + tasks.length + " tasks reviewed");
    track(head,tasks);
    page.append(head,node("p","hint","Uncheck unfinished tasks. The customer will see your room summary."));
    for (const group of room.groups) {
      const open = expanded.has(group);
      const name = heading(group.title,group.tasks,() => {
        if (open) expanded.delete(group);
        else expanded.add(group);
        render(true);
        $(group.tasks[0].id + "-group").focus({preventScroll:true});
      });
      name.id = group.tasks[0].id + "-group";
      name.setAttribute("aria-expanded",open);
      const card = node("section","card group",node("div","line",name,bulk(group.title,group.tasks),icon("down")));
      if (open) card.append(...group.tasks.map(taskRow));
      page.append(card);
    }
    if (tasks.some(t => !answers[t.id])) {
      page.append(button("textButton",() => mark(tasks,"incomplete"),"Mark remaining tasks incomplete"));
    }
    roomReason(tasks);
  }
  function nextTask() {
    const section = room && count(groupTasks(room)).left ? room : report.sections.find(s => count(groupTasks(s)).left);
    if (!section) return go("review");
    if (!reasons[section.id]?.trim() && groupTasks(section).some(unfinished)) {
      if (room !== section) go("room",section,section.groups.find(g => g.tasks.some(unfinished)));
      $("roomReason").querySelector("textarea").focus();
      return;
    }
    const group = section.groups.find(g => count(g.tasks).left);
    go("room",section,group);
    const el = $("item-" + group.tasks.find(t => !reviewed(t)).id);
    el.scrollIntoView({block:"center"});
    el.querySelector("input").focus({preventScroll:true});
  }
  function review() {
    const {complete,exceptions} = count(all);
    const submitted = report.submittedAt;
    if (submitted) page.append(node("div","success",icon("check")));
    page.append(node("h1","",submitted ? "Checklist submitted" : "Review checklist"),
      node("p","",report.service),node("div","stats",...[["Complete",complete],["Incomplete",exceptions]]
        .map(([label,n]) => node("p",label !== "Complete" && n ? "issue" : "",node("b","",String(n)),label))));
    if (exceptions) page.append(node("h2","","Unfinished work by room"));
    for (const section of report.sections) {
      const pending = groupTasks(section).filter(unfinished);
      if (!pending.length) continue;
      const top = node("div","row",node("strong","",section.title + " · " + pending.length + " incomplete"));
      const groups = section.groups.filter(g => g.tasks.some(unfinished));
      if (!submitted) top.append(button("",() => go("room",section,groups[0]),"Edit"));
      const card = node("section","card summary",top);
      for (const g of groups) {
        card.append(node("b","",g.title),node("ul","",...g.tasks.filter(unfinished).map(t => node("li","",t.label))));
      }
      card.append(node("div","roomSummary",node("strong","","Reason"),node("p","",reasons[section.id])));
      page.append(card);
    }
    page.append(node("p","hint",submitted ? "Return to the visit to clock out. The office sends the work summary with the final invoice when it marks the booking Completed." :
      "The customer will see this checklist and your reasons with the final invoice. Keep internal notes separate. Submitting locks the report."));
    if (!submitted) page.append(button("textButton",() => go("home"),icon("back"),"Edit checklist"));
  }
  async function submit() {
    if (busy || count(all).left) return;
    lock(true);
    try {
      if (!await flush()) return;
      report = await api("submit_checklist");
      answers = report.answers;
      reasons = report.reasons;
      warn();
      saved();
      go("review");
    } catch (e) { warn(e.message); }
    finally { lock(false); }
  }
  function update() {
    for (const fn of progress) fn();
    const c = count(all);
    $("count").replaceChildren(node("strong","",c.complete + " complete"),
      c.left ? c.left + " to review" : c.exceptions ? c.exceptions + " unfinished" : "All tasks reviewed");
    const last = mode === "review";
    primary.replaceChildren(last ? (report.submittedAt ? "Done" : "Submit checklist") :
      !c.left ? "Review checklist" : room && groupTasks(room).some(unfinished) && !reasons[room.id]?.trim() ?
        "Add reason" : room && !count(groupTasks(room)).left ? "Next area" : "Next task",
      icon(last ? "check" : "arrow"));
    primary.onclick = last ? (report.submittedAt ? dismiss : submit) : nextTask;
  }
  function render(stay = false) {
    const position = scroll.scrollTop;
    page.replaceChildren();
    $("roomReason").hidden = true;
    $("roomReason").replaceChildren();
    progress = [];
    back.hidden = mode === "home" || !!report.submittedAt;
    $("brand").hidden = !back.hidden;
    if (!back.hidden) {
      back.replaceChildren(icon("back"),"All areas");
      back.onclick = () => go("home");
    }
    if (mode === "home") home();
    else if (mode === "room") roomPage();
    else review();
    update();
    document.querySelector("footer").hidden = false;
    if (!stay) page.focus({preventScroll:true});
    scroll.scrollTop = stay ? position : 0;
  }
  async function init() {
    warn();
    try {
      report = await api("checklist");
      answers = report.answers;
      reasons = report.reasons;
      for (const section of report.sections) for (const t of groupTasks(section)) roomFor.set(t.id,section.id);
      all = report.sections.flatMap(groupTasks);
      saved();
      go(report.submittedAt ? "review" : "home");
    } catch (e) {
      page.textContent = "";
      warn(e.message,"Retry",init);
    }
  }
  init();
})();
