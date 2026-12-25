(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const roleName = role => role === "manager" ? "Manager + Cleaner" : "Employee";
  const sessionKey = "iman.staff.employeeId";
  const zone = "America/New_York";
  const dateKey = date => date.toLocaleDateString("sv-SE", { timeZone: zone });
  const clean = value => String(value || "").trim().toLowerCase();
  const checklist = new Map();
  let employeeId = "", generation = 0, requestNumber = 0, recovery = false;
  let kind = "booking", current = null, manager = false, tasks = [], mine = new Set();
  function notice(id, message = "", error = false) {
    $(id).textContent = message;
    $(id).classList.toggle("error", error);
  }
  function closeTask() {
    current = null;
    $("detail").close();
    $("info").replaceChildren();
    $("roster").replaceChildren();
    $("taskTitle").textContent = "";
    $("assign").hidden = true;
  }
  function lock(message = "") {
    generation++;
    employeeId = "";
    manager = false;
    kind = "booking";
    tasks = [];
    mine.clear();
    checklist.clear();
    try { sessionStorage.removeItem(sessionKey); } catch {}
    closeTask();
    $("list").replaceChildren();
    $("identity").textContent = "";
    $("find").value = $("findStaff").value = "";
    $("scope").value = "all";
    $("dates").value = "upcoming";
    $("desk").hidden = true;
    $("gate").hidden = false;
    $("login").reset();
    setMode(false);
    notice("loginStatus", message, !!message);
  }
  async function api(operation, body, extra = {}) {
    const attempt = generation;
    const params = new URLSearchParams({ operation, ...extra });
    const options = {
      method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "X-Staff-Desk": "web", "X-Employee-Id": employeeId }
    };
    if (body) {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    let response, result;
    try {
      response = await fetch("/api/crm/staff-desk?" + params, options);
      result = await response.json();
    } catch { throw Error("Couldn’t reach Staff Desk. Check your connection and try again."); }
    if (attempt !== generation && operation !== "logout") throw Error("Session changed.");
    if (!response.ok) {
      if (operation === "logout" && response.status === 401) return;
      if (employeeId && [401,403].includes(response.status)) lock("Your session ended. Sign in again.");
      throw Error(result.error || "Please try again.");
    }
    return result;
  }
  function reveal(show) {
    $("password").type = show ? "text" : "password";
    $("slash").toggleAttribute("hidden", !show);
    $("reveal").setAttribute("aria-pressed", String(show));
    $("reveal").setAttribute("aria-label", show ? "Hide password" : "Show password");
  }
  function setMode(reset) {
    recovery = reset;
    $("heading").textContent = reset ? "Password help" : "Staff Desk";
    $("instructions").textContent = reset
      ? "Enter the ID from your invitation. We’ll email a one-time link to your address on file. Need an ID? Ask your manager."
      : "Sign in to see your visits and walkthroughs.";
    $("secret").hidden = $("password").disabled = reset;
    $("password").value = "";
    reveal(false);
    $("submit").hidden = false;
    $("submit").firstElementChild.textContent = reset ? "Email me a link" : "Sign in";
    $("mode").textContent = reset ? "Back to sign in" : "Set up or reset password";
    notice("loginStatus");
  }
  $("mode").onclick = () => { setMode(!recovery); $("staffId").focus(); };
  $("reveal").onclick = () => reveal($("password").type === "password");
  $("staffId").oninput = () => { notice("loginStatus"); $("submit").hidden = false; };
  $("login").onsubmit = async event => {
    event.preventDefault();
    if ($("submit").disabled || $("submit").hidden) return;
    const match = /^(?:IMAN-?)?([0-9]{6})$/i.exec($("staffId").value.trim());
    if (!match) return notice("loginStatus", "Enter an ID like IMAN-123456.", true);
    const id = "IMAN-" + match[1];
    $("submit").disabled = $("mode").disabled = $("staffId").disabled = true;
    notice("loginStatus", recovery ? "Requesting link…" : "Signing in…");
    try {
      if (recovery) {
        await api("recover", { employeeId: id });
        notice("loginStatus", "If this ID is active, check your email and open the newest link to set your password.");
        $("submit").hidden = true;
      } else {
        const result = await api("login", { employeeId: id, password: $("password").value });
        if (result.employeeId !== id) throw Error("Sign in again.");
        $("login").reset();
        reveal(false);
        openDesk(id);
      }
    } catch (error) { notice("loginStatus", error.message, true); }
    finally { $("submit").disabled = $("mode").disabled = $("staffId").disabled = false; }
  };
  $("signout").onclick = async () => {
    const end = api("logout", {});
    lock();
    $("submit").disabled = true;
    try { await end; } catch {
      notice("loginStatus", "Unable to confirm sign-out. Close this browser if you’re on a shared device.", true);
    } finally { $("submit").disabled = false; }
  };
  function openDesk(id) {
    employeeId = id;
    try { sessionStorage.setItem(sessionKey, id); } catch {}
    $("gate").hidden = true;
    $("desk").hidden = false;
    $("scope").hidden = true;
    $("identity").textContent = id;
    refresh();
  }
  function visits(booking) {
    return [booking.schedule, booking.estimate?.secondVisitSchedule].flatMap((time, i, times) => {
      if (!time) return [];
      const day = new Date(time);
      if (isNaN(day.getTime())) return [];
      const preference = booking.estimate?.arrivalPreference;
      const flexible = preference?.flexible && preference.confirmationStatus !== "confirmed";
      return [{
        kind: "booking", taskId: booking.id, name: booking.clientName || "Customer",
        service: (booking.serviceLabel || booking.service || "Cleaning") + (times[1] ? " · Visit " + (i + 1) + " of 2" : ""),
        date: dateKey(day),
        time: flexible ? (preference.windowLabel || "Flexible arrival") :
          day.toLocaleTimeString("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit" }),
        sort: day.getTime(), address: booking.address, status: booking.status, notes: booking.notes,
        order: booking.orderNumber, key: booking.id + "/" + (i + 1)
      }];
    });
  }
  function walkthrough(row) {
    const visit = row.walkthrough;
    const date = visit.confirmation?.date || visit.preferredDate;
    const time = visit.confirmation?.time || visit.preferredTime;
    const dateValue = Date.parse(date + "T" + (time || "00:00"));
    return { kind: "walkthrough", taskId: row.id, name: row.businessName || row.customerName || "Walkthrough",
      service: row.customerName && row.businessName ? row.customerName : "Walkthrough",
      date, time, sort: Number.isNaN(dateValue) ? Infinity : dateValue, address: row.address, status: row.status };
  }
  async function refresh() {
    if (!employeeId) return;
    const serial = ++requestNumber, attempt = generation;
    $("refresh").disabled = true;
    notice("status", "Loading schedule…");
    try {
      const result = await api("tasks");
      if (serial !== requestNumber || attempt !== generation) return;
      if (result.employeeId !== employeeId) return lock("Sign in again.");
      manager = result.role === "manager";
      mine = new Set((result.myAssignments || []).map(taskKey));
      tasks = [...result.bookings.flatMap(visits), ...result.quotes.map(walkthrough)].sort((a,b) => a.sort - b.sort);
      $("scope").hidden = !manager;
      $("identity").textContent = employeeId + " · " + roleName(result.role);
      if (current && !tasks.some(task => taskKey(current) === taskKey(task))) closeTask();
      notice("status");
      render();
    } catch (error) {
      if (serial === requestNumber && attempt === generation) {
        tasks = [];
        $("list").replaceChildren();
        closeTask();
        notice("status", error.message, true);
      }
    } finally { if (serial === requestNumber) $("refresh").disabled = false; }
  }
  const taskKey = task => task.kind + "/" + task.taskId;
  function dayLabel(task) {
    const day = new Date(task.date + "T12:00:00Z");
    return isNaN(day.getTime()) ? task.date || "To schedule" :
      day.toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", weekday: "short",
        year: day.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : "numeric" });
  }
  function render() {
    const list = $("list"), term = clean($("find").value), today = dateKey(new Date());
    list.replaceChildren();
    $("visits").setAttribute("aria-pressed", String(kind === "booking"));
    $("walks").setAttribute("aria-pressed", String(kind === "walkthrough"));
    $("dates").hidden = kind !== "booking";
    for (const task of tasks) {
      if (task.kind !== kind) continue;
      const own = mine.has(taskKey(task));
      if (manager && $("scope").value === "mine" && !own) continue;
      if (kind === "booking" && $("dates").value === "upcoming" && (task.date < today || task.status === "Completed")) continue;
      if (![task.name, task.address, task.service, task.order].some(text => clean(text).includes(term))) continue;
      const item = node("button", null, "task");
      const when = node("span", dayLabel(task), "when");
      when.append(node("small", task.time));
      const info = node("span");
      info.append(node("strong", task.name), node("small", task.service));
      if (task.status || own) info.append(node("span", [task.status, own && "Assigned to you"].filter(Boolean).join(" · "), "tag"));
      item.append(when, info, node("span", "→"));
      item.onclick = () => showTask(task);
      list.append(item);
    }
    if (!list.childElementCount) list.append(node("p", kind === "booking" ? "No visits match this view." : "No walkthroughs match this view.", "empty"));
  }
  function showTask(task) {
    current = task;
    $("taskTitle").textContent = task.name;
    $("taskType").textContent = task.kind === "booking" ? "Visit details" : "Walkthrough";
    const info = $("info");
    info.replaceChildren(node("p", [dayLabel(task), task.time, "New York time"].filter(Boolean).join(" · ")));
    for (const text of [task.service,task.status,task.order && "Order " + task.order,task.notes]) if (text) info.append(node("p", text));
    if (task.address) {
      const link = node("a",task.address);
      link.href = "https://maps.apple.com/?daddr=" + encodeURIComponent(task.address);
      link.target = "_blank";
      link.rel = "noreferrer";
      info.append(link);
    }
    if (task.kind === "booking") {
      info.append(node("h3","Visit preparation"));
      const done = checklist.get(task.key) || new Set();
      checklist.set(task.key, done);
      for (const step of ["Review access instructions","Check supplies and equipment","Review the arrival plan"]) {
        const label = node("label"), box = node("input");
        box.type = "checkbox";
        box.checked = done.has(step);
        box.onchange = () => box.checked ? done.add(step) : done.delete(step);
        label.append(box, step);
        info.append(label);
      }
      info.append(node("small", "Checklist progress stays in this tab until you reload or sign out."));
    }
    $("assign").hidden = !manager;
    $("detail").showModal();
    $("detail").scrollTop = 0;
    if (manager) loadTeam(task);
  }
  const save = $("assign").querySelector("button");
  const selected = () => Array.from($("roster").querySelectorAll("input:checked"), box => box.value);
  async function loadTeam(task) {
    $("roster").replaceChildren();
    $("findStaff").value = "";
    save.disabled = true;
    notice("teamStatus","Loading staff…");
    try {
      const result = await api("assignment", null, { kind: task.kind, taskId: task.taskId });
      if (task !== current) return;
      for (const person of result.employees) {
        const label = node("label"), box = node("input");
        box.type = "checkbox";
        box.value = person.id;
        box.checked = result.employeeIds.includes(person.id);
        const name = node("span",person.name + (person.id === employeeId ? " (you)" : ""));
        name.append(node("small", person.id + " · " + roleName(person.role)));
        label.append(box, name);
        $("roster").append(label);
      }
      countTeam();
    } catch (error) { if (current === task) notice("teamStatus",error.message,true); }
  }
  function countTeam() {
    const n = selected().length;
    save.disabled = n > 20;
    notice("teamStatus", n > 20 ? "Select up to 20 people." : n ? n + " selected" : "Saving will leave this task unassigned.", n > 20);
  }
  $("roster").onchange = countTeam;
  $("findStaff").oninput = () => {
    const query = clean($("findStaff").value);
    for (const label of $("roster").children) label.hidden = !clean(label.textContent).includes(query);
  };
  $("assign").onsubmit = async event => {
    event.preventDefault();
    if (!current || !manager || save.disabled) return;
    const task = current, employeeIds = selected();
    save.disabled = true;
    $("roster").inert = true;
    notice("teamStatus","Saving…");
    try {
      await api("assign", { kind: task.kind, taskId: task.taskId, employeeIds });
      if (employeeIds.includes(employeeId)) mine.add(taskKey(task)); else mine.delete(taskKey(task));
      render();
      if (current === task) notice("teamStatus","Assignments saved.");
    } catch (error) { if (current === task) notice("teamStatus",error.message,true); }
    finally { $("roster").inert = false; if (current === task) save.disabled = false; }
  };
  $("close").onclick = closeTask;
  $("detail").oncancel = closeTask;
  $("visits").onclick = () => { kind = "booking"; render(); };
  $("walks").onclick = () => { kind = "walkthrough"; render(); };
  $("find").oninput = $("dates").onchange = $("scope").onchange = render;
  $("refresh").onclick = refresh;
  document.addEventListener("visibilitychange", () => { if (!document.hidden && employeeId) refresh(); });
  window.addEventListener("pageshow", event => { if (event.persisted && employeeId) refresh(); });
  try {
    const id = sessionStorage.getItem(sessionKey);
    if (/^IMAN-[0-9]{6}$/.test(id)) openDesk(id);
  } catch {}
})();
