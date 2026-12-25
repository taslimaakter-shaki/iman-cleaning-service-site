(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  const sessionKey = "iman.staff.employeeId";
  const zone = "America/New_York";
  const dateKey = date => date.toLocaleDateString("sv-SE", { timeZone: zone });
  const timeLabel = date => date.toLocaleTimeString("en-US", { timeZone: zone, hour:"numeric", minute:"2-digit" });
  function duration(minutes) {
    if (!minutes) return "Duration not set";
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    const parts = [hours && hours + (hours === 1 ? " hour" : " hours"), rest && rest + " min"];
    return parts.filter(Boolean).join(" and ") + " (work hours)";
  }
  // Do month arithmetic on date-only values, independent of the device's time zone.
  const calendarDate = key => new Date(key + "T12:00:00Z");
  const calendarKey = date => date.toISOString().slice(0, 10);
  const fullDay = key => calendarDate(key).toLocaleDateString("en-US", {timeZone:"UTC",weekday:"long",month:"long",day:"numeric"});
  const clean = value => String(value || "").trim().toLowerCase();
  const checklist = new Map();
  let employeeId = "", generation = 0, requestNumber = 0, recovery = false;
  let kind = "booking", current = null, tasks = [];
  let selected = "", recordURL = "";
  function clearRecord() {
    if (recordURL) URL.revokeObjectURL(recordURL);
    recordURL = "";
  }
  function notice(id, message = "", error = false) {
    $(id).textContent = message;
    $(id).classList.toggle("error", error);
  }
  function closeTask() {
    clearRecord();
    current = null;
    $("detail").close();
    $("info").replaceChildren();
    $("taskTitle").textContent = "";
  }
  function lock(message = "") {
    generation++;
    employeeId = "";
    kind = "booking";
    selected = "";
    tasks = [];
    checklist.clear();
    try { sessionStorage.removeItem(sessionKey); } catch {}
    closeTask();
    clearSchedule();
    $("identity").textContent = "";
    $("find").value = "";
    $("dates").value = "upcoming";
    $("desk").hidden = true;
    $("gate").hidden = false;
    $("login").reset();
    setMode(false);
    notice("loginStatus", message, !!message);
  }
  async function api(operation, body, query = {}) {
    const attempt = generation;
    const params = new URLSearchParams({ operation, ...query });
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
      if (response.ok && operation === "visit-pdf") {
        if (response.headers.get("content-type")?.split(";")[0] !== "application/pdf") throw Error();
        result = await response.blob();
      } else result = await response.json();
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
    $("instructions").hidden = !reset;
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
    $("identity").textContent = id;
    render();
    refresh();
  }
  function visits(booking) {
    return [booking.schedule, booking.estimate?.secondVisitSchedule].flatMap((time, i, times) => {
      if (!time) return [];
      const day = new Date(time);
      if (isNaN(day.getTime())) return [];
      const arrival = booking.estimate?.arrivalPreference;
      const flexible = arrival?.flexible && arrival.confirmationStatus !== "confirmed";
      return [{
        kind: "booking", taskId: booking.id, name: booking.clientName || "Customer",
        service: (booking.serviceLabel || booking.service || "Cleaning") + (times[1] ? " · Visit " + (i + 1) + " of 2" : ""),
        date: dateKey(day), minutes: booking.durationMinutes,
        time: flexible ? "Flexible arrival" : timeLabel(day),
        sort: day.toLocaleTimeString("en-GB", { timeZone: zone, hour:"2-digit", minute:"2-digit" }),
        address: booking.address, status: booking.status,
        visit: i + 1, key: booking.id + "/" + (i + 1)
      }];
    });
  }
  function walkthrough(row) {
    const visit = row.walkthrough;
    const date = visit.confirmation?.date || visit.preferredDate;
    const time = visit.confirmation?.time || visit.preferredTime;
    const formatted = /^\d\d:\d\d$/.test(time) ?
      new Date("2000-01-01T" + time + ":00Z").toLocaleTimeString("en-US",{timeZone:"UTC",hour:"numeric",minute:"2-digit"}) : time;
    return { kind: "walkthrough", taskId: row.id, name: row.businessName || row.customerName || "Walkthrough",
      service: row.customerName && row.businessName ? row.customerName : "Walkthrough",
      date, time: (visit.confirmation ? "" : "Requested · ") + (formatted || "Time not set"),
      sort: time || "", address: row.address, status: row.status };
  }
  async function refresh() {
    if (!employeeId) return;
    const serial = ++requestNumber, attempt = generation;
    $("refresh").disabled = true;
    notice("status", "Loading assignments…");
    try {
      const result = await api("tasks");
      if (serial !== requestNumber || attempt !== generation) return;
      if (result.employeeId !== employeeId || result.role !== "employee") return lock("Sign in again.");
      tasks = [...result.bookings.flatMap(visits), ...result.quotes.map(walkthrough)]
        .sort((a,b) => (a.date || "9999-12-31").localeCompare(b.date || "9999-12-31") || a.sort.localeCompare(b.sort));
      $("identity").textContent = employeeId + " · Cleaner";
      if (current) {
        const updated = tasks.find(task => taskKey(current) === taskKey(task));
        if (updated) showTask(updated);
        else closeTask();
      }
      notice("status");
      render();
    } catch (error) {
      if (serial === requestNumber && attempt === generation) {
        tasks = [];
        clearSchedule();
        closeTask();
        notice("status", error.message, true);
      }
    } finally { if (serial === requestNumber) $("refresh").disabled = false; }
  }
  const taskKey = task => task.kind + "/" + (task.key || task.taskId);
  function clearSchedule() {
    for (const id of ["list","days","monthTitle","daySummary"]) $(id).replaceChildren();
  }
  function chooseDay(key, focus = false) {
    selected = key;
    render();
    if (focus) $("days").querySelector('[aria-pressed="true"]').focus({ preventScroll:true });
  }
  function moveMonth(offset) {
    const first = calendarDate(selected.slice(0,7) + "-01");
    first.setUTCMonth(first.getUTCMonth() + offset);
    const key = calendarKey(first);
    chooseDay(tasks.find(task => task.date?.startsWith(key.slice(0,7)))?.date || key);
  }
  function renderMonth(today) {
    const first = calendarDate(selected.slice(0,7) + "-01");
    $("monthTitle").textContent = first.toLocaleDateString("en-US",{timeZone:"UTC",month:"long",year:"numeric"});
    const days = $("days");
    days.replaceChildren();
    const byDay = new Map();
    for (const task of tasks) {
      if (!byDay.has(task.date)) byDay.set(task.date, []);
      byDay.get(task.date).push(task);
    }
    const day = new Date(first);
    for (let i = 0; i < first.getUTCDay(); i++) days.append(node("span"));
    while (day.getUTCMonth() === first.getUTCMonth()) {
      const key = calendarKey(day);
      const items = byDay.get(key) || [];
      const button = node("button", day.getUTCDate(), "day");
      button.tabIndex = selected === key ? 0 : -1;
      button.setAttribute("aria-pressed", String(selected === key));
      if (today === key) button.setAttribute("aria-current","date");
      const count = items.length;
      button.setAttribute("aria-label", fullDay(key) + ", " + count + (count === 1 ? " appointment" : " appointments"));
      const dots = node("span", null, "dots");
      for (const type of new Set(items.map(item => item.kind))) dots.append(node("span", null, type));
      button.append(dots);
      button.onclick = () => chooseDay(key, true);
      days.append(button);
      day.setUTCDate(day.getUTCDate()+1);
    }
    const summary = $("daySummary"), items = byDay.get(selected) || [];
    const total = items.reduce((sum,item) => sum + (item.minutes || 0),0);
    const meta = items.length + (items.length === 1 ? " appointment" : " appointments");
    summary.replaceChildren(node("h2",fullDay(selected)), node("p",meta + (total ? " · " + duration(total) : "")));
  }
  function dayLabel(task) {
    const day = new Date(task.date + "T12:00:00Z");
    return isNaN(day.getTime()) ? task.date || "To schedule" :
      day.toLocaleDateString("en-US", { timeZone: zone, month: "short", day: "numeric", weekday: "short",
        year: day.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : "numeric" });
  }
  function render() {
    const list = $("list"), term = clean($("find").value), today = dateKey(new Date());
    const calendar = kind === "calendar";
    list.replaceChildren();
    $("calendar").setAttribute("aria-pressed", String(calendar));
    $("search").hidden = calendar;
    $("scheduleView").classList.toggle("calendarView",calendar);
    $("month").hidden = $("daySummary").hidden = !calendar;
    if (calendar) {
      if (!selected) selected = tasks.find(task => task.date >= today && task.status !== "Completed")?.date || today;
      renderMonth(today);
    }
    $("visits").setAttribute("aria-pressed", String(kind === "booking"));
    $("walks").setAttribute("aria-pressed", String(kind === "walkthrough"));
    $("dates").hidden = kind !== "booking";
    for (const task of tasks) {
      if (calendar ? task.date !== selected : task.kind !== kind) continue;
      if (kind === "booking" && $("dates").value === "upcoming" && (task.date < today || task.status === "Completed")) continue;
      if (!calendar && ![task.name, task.address, task.service].some(text => clean(text).includes(term))) continue;
      const item = node("button", null, "task");
      const when = node("span", calendar ? task.time : dayLabel(task), "when");
      if (!calendar && task.time) when.append(node("small", task.time));
      when.append(node("small", duration(task.minutes), "duration"));
      const info = node("span");
      info.append(node("strong", task.name), node("small", task.kind === "walkthrough" ? "Walkthrough" : task.service));
      if (task.kind === "walkthrough" && task.service !== "Walkthrough") info.append(node("small",task.service));
      if (calendar && task.address) info.append(node("small", task.address));
      if (task.status && (task.kind === "walkthrough" || task.status === "Completed")) info.append(node("span", task.status, "tag"));
      item.append(when, info, node("span", "→"));
      item.onclick = () => showTask(task);
      list.append(item);
    }
    if (!list.childElementCount) list.append(node("p", calendar ? "No appointments for this day." :
      kind === "booking" ? "No visits match this view." : "No walkthroughs match this view.", "empty"));
    if (calendar) {
      const next = tasks.find(task => task.date > selected && task.status !== "Completed");
      if (next) {
        const jump = node("button","Next appointment · " + dayLabel(next) + " →","jump");
        jump.onclick = () => chooseDay(next.date,true);
        list.append(jump);
      }
    }
  }
  function visitRecord(task) {
    const panel = node("div", null, "visitRecord");
    const button = node("button", "View cleaner PDF", "primary");
    const message = node("small", "", "error");
    message.setAttribute("role", "alert");
    panel.append(button, message);
    button.onclick = async () => {
      button.disabled = true;
      button.textContent = "Opening PDF…";
      message.textContent = "";
      // Open from the tap itself so mobile browsers allow the new tab.
      const preview = window.open("about:blank", "_blank");
      if (preview) preview.opener = null;
      try {
        const pdf = await api("visit-pdf", null, { taskId: task.taskId, visit: task.visit });
        if (current !== task || !panel.isConnected) return preview?.close();
        clearRecord();
        recordURL = URL.createObjectURL(pdf);
        if (preview && !preview.closed) preview.location.replace(recordURL);
        else {
          const link = node("a", "Open PDF", "primary");
          link.href = recordURL;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          button.replaceWith(link);
          link.focus();
        }
      } catch (error) {
        preview?.close();
        message.textContent = error.message;
      } finally {
        button.disabled = false;
        button.textContent = "View cleaner PDF";
      }
    };
    return panel;
  }
  function showTask(task) {
    clearRecord();
    current = task;
    $("taskTitle").textContent = task.name;
    $("taskType").textContent = task.kind === "booking" ? "Visit details" : "Walkthrough";
    const info = $("info");
    info.replaceChildren(node("p", [dayLabel(task), task.time, "New York time"].filter(Boolean).join(" · ")));
    info.append(node("p",duration(task.minutes),"duration"));
    if (task.service) info.append(node("p", task.service));
    if (task.kind === "walkthrough" && task.status) info.append(node("p", task.status));
    if (task.address) {
      const link = node("a",task.address);
      link.href = "https://maps.apple.com/?daddr=" + encodeURIComponent(task.address);
      link.target = "_blank";
      link.rel = "noreferrer";
      info.append(link);
    }
    if (task.kind === "booking") {
      info.append(visitRecord(task), node("h3","Visit preparation"));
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
    if (!$("detail").open) {
      $("detail").showModal();
      $("detail").scrollTop = 0;
    }
  }
  $("close").onclick = closeTask;
  $("detail").oncancel = closeTask;
  $("visits").onclick = () => { kind = "booking"; render(); };
  $("calendar").onclick = () => { kind = "calendar"; render(); };
  $("previous").onclick = () => moveMonth(-1);
  $("next").onclick = () => moveMonth(1);
  $("today").onclick = () => chooseDay(dateKey(new Date()),true);
  $("days").onkeydown = event => {
    const step = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 }[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const day = calendarDate(selected);
    day.setUTCDate(day.getUTCDate() + step);
    chooseDay(calendarKey(day),true);
  };
  $("walks").onclick = () => { kind = "walkthrough"; render(); };
  $("find").oninput = $("dates").onchange = render;
  $("refresh").onclick = refresh;
  document.addEventListener("visibilitychange", () => { if (!document.hidden && employeeId) refresh(); });
  window.addEventListener("pageshow", event => { if (event.persisted && employeeId) refresh(); });
  try {
    const id = sessionStorage.getItem(sessionKey);
    if (/^IMAN-[0-9]{6}$/.test(id)) openDesk(id);
  } catch {}
})();
