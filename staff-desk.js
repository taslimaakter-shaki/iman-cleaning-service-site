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
  function duration(minutes, scheduled = false) {
    if (!minutes) return "Duration not set";
    const hours = Math.floor(minutes / 60), rest = minutes % 60;
    const parts = [hours && hours + (hours === 1 ? " hour" : " hours"), rest && rest + " min"];
    const length = parts.filter(Boolean).join(" and ");
    return scheduled ? "Scheduled for " + length : length + " (work hours)";
  }
  // Do month arithmetic on date-only values, independent of the device's time zone.
  const calendarDate = key => new Date(key + "T12:00:00Z");
  const calendarKey = date => date.toISOString().slice(0, 10);
  const fullDay = key => calendarDate(key).toLocaleDateString("en-US", {timeZone:"UTC",weekday:"long",month:"long",day:"numeric"});
  const clean = value => String(value || "").trim().toLowerCase();
  let employeeId = "", generation = 0, requestNumber = 0, recovery = false;
  let kind = "booking", current = null, tasks = [];
  let selected = "", recordURL = "", clockTick;
  const checklistSheet = $("checklistSheet");
  const contactSheet = $("contactSheet");
  const decisionAlert = $("decisionAlert");
  let decisionTimer, checkingDecisions = false, leader = false;
  const seenDecisions = new Set();
  function stopDecisions() {
    leader = false;
    clearInterval(decisionTimer);
    decisionTimer = null;
    decisionAlert.close();
    $("decisionVisit").textContent = "";
  }
  async function checkDecisions() {
    if (!leader || checkingDecisions || document.hidden || decisionAlert.open || contactSheet.open || checklistSheet.open || review.open) return;
    const attempt = generation;
    checkingDecisions = true;
    try {
      const {decisions} = await api("plan-decisions");
      if (!leader || document.hidden || attempt !== generation || contactSheet.open || checklistSheet.open || review.open) return;
      for (const decision of decisions) {
        const task = tasks.find(t => t.taskId === decision.taskId && t.visit === 1);
        if (!task) continue;
        const key = "iman.decision." + employeeId + "." + task.taskId;
        const stamp = decision.decidedAt;
        if (seenDecisions.has(key + stamp)) continue;
        try { if (localStorage.getItem(key) === stamp) continue; } catch {}
        const approved = decision.status === "approved";
        $("decisionIcon").replaceChildren(symbol("check"));
        $("decisionTitle").textContent = approved ? "Customer approved the recommended plan" : "Customer kept the original plan";
        $("decisionVisit").textContent = [task.name,dayLabel(task),task.time].join(" · ");
        $("decisionDetail").textContent = approved ? "Follow the updated cleaning instructions and work time in the visit." :
          "Keep the original work time and check the customer’s priorities in the walkthrough.";
        const dismiss = () => {
          seenDecisions.add(key + stamp);
          try { localStorage.setItem(key,stamp); } catch {}
          decisionAlert.close();
          checkDecisions();
        };
        $("decisionDone").onclick = dismiss;
        decisionAlert.oncancel = event => { event.preventDefault(); dismiss(); };
        decisionAlert.showModal();
        refresh();
        break;
      }
    } catch { /* The foreground poll retries without interrupting shift work. */ }
    finally { checkingDecisions = false; }
  }
  function closeContact() {
    contactSheet.close();
    contactSheet.replaceChildren();
  }
  function openContact(query, channel) {
    const frame = node("iframe");
    frame.title = "Customer calls and texts";
    frame.allow = "microphone 'self'";
    frame.src = "/staff-contact.html?" + new URLSearchParams({...query, channel});
    contactSheet.replaceChildren(frame);
    contactSheet.showModal();
  }
  contactSheet.oncancel = event => {
    event.preventDefault();
    contactSheet.firstChild?.contentWindow?.postMessage("dismiss-contact",location.origin);
  };
  window.addEventListener("message", event => {
    if (event.origin === location.origin && event.source === contactSheet.firstChild?.contentWindow &&
        event.data === "close-contact") closeContact();
  });
  window.addEventListener("pagehide",closeContact);
  function clearChecklist() {
    checklistSheet.close();
    checklistSheet.replaceChildren();
  }
  function openChecklist(query) {
    if (checklistSheet.open) return;
    const frame = node("iframe");
    frame.title = "Cleaning checklist";
    frame.src = "/staff-checklist.html?" + new URLSearchParams(query);
    checklistSheet.replaceChildren(frame);
    checklistSheet.showModal();
  }
  checklistSheet.oncancel = event => {
    event.preventDefault();
    checklistSheet.firstChild?.contentWindow?.postMessage("dismiss-checklist",location.origin);
  };
  window.addEventListener("message", event => {
    if (event.origin === location.origin && event.source === checklistSheet.firstChild?.contentWindow &&
        event.data === "close-checklist") {
      clearChecklist();
      $("info").querySelector(".myWork")?.dispatchEvent(new Event("sync"));
    }
  });
  function clearRecord() {
    clearChecklist();
    closeContact();
    if (recordURL) URL.revokeObjectURL(recordURL);
    recordURL = "";
  }
  function notice(id, message = "", error = false) {
    $(id).textContent = message;
    $(id).classList.toggle("error", error);
  }
  function closeTask() {
    clearInterval(clockTick);
    dismissReview();
    clearRecord();
    current = null;
    $("detail").close();
    $("info").replaceChildren();
    $("taskTitle").textContent = "";
  }
  function lock(message = "") {
    stopDecisions();
    media.clear();
    generation++;
    employeeId = "";
    kind = "booking";
    selected = "";
    tasks = [];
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
      if (response.ok && operation === "visit-photo") {
        if (response.headers.get("content-type")?.split(";")[0] !== "image/jpeg") throw Error();
        result = await response.blob();
      } else if (response.ok && operation === "visit-pdf") {
        if (response.headers.get("content-type")?.split(";")[0] !== "application/pdf") throw Error();
        result = await response.blob();
      } else result = await response.json();
    } catch { throw Error("Couldn’t reach Staff Desk. Check your connection and try again."); }
    if (attempt !== generation && operation !== "logout") throw Error("Session changed.");
    if (!response.ok) {
      if (operation === "logout" && response.status === 401) return;
      if (employeeId && [401,403].includes(response.status)) lock("Your session ended. Sign in again.");
      throw Object.assign(Error(result.error || "Please try again."),{status:response.status});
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
      media.retain(tasks);
      if (result.isShiftLeader && !leader) {
        leader = true;
        decisionTimer = setInterval(checkDecisions,12000);
        checkDecisions();
      } else if (!result.isShiftLeader && leader) stopDecisions();
      $("identity").textContent = employeeId + (result.isShiftLeader ? " · Shift Leader Cleaner" : " · Cleaner");
      if (current) {
        const updated = tasks.find(task => taskKey(current) === taskKey(task));
        if (!updated) closeTask();
        else if (JSON.stringify({...current,minutes:updated.minutes}) !== JSON.stringify(updated)) showTask(updated);
        else {
          // The approved duration can change while an unsaved note or upload is open.
          current.minutes = updated.minutes;
          const length = $("info").querySelector(".scheduledLength");
          if (length) length.textContent = duration(updated.minutes,true);
          $("info").querySelector(".myWork")?.dispatchEvent(new Event("sync"));
        }
      } else {
        const params = new URLSearchParams(location.search);
        if (params.has("taskId")) {
          const visit = tasks.find(t => t.kind === "booking" && t.taskId === params.get("taskId") &&
            String(t.visit) === (params.get("visit") || "1"));
          history.replaceState(null, "", location.pathname);
          if (visit) showTask(visit);
        }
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
  const symbols = {
    clock:"M12 7v5l3 2 M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0Z",
    calendar:"M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16 M8 14h2 M14 14h2 M8 17h2",
    pin:"M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z M15 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
    file:"M6 3h8l5 5v13H6z M14 3v6h5 M9 13h7 M9 17h5",
    verify:"M4 4h16v16H4z M8 12l3 3 6-7",
    refresh:"M20 10a8 8 0 1 0-.8 6 M20 4v6h-6",
    start:"M8 5v14l11-7z", pause:"M8 5v14 M16 5v14", stop:"M6 6h12v12H6z",
    check:"M4 12l5 5L20 6", note:"M13 5H5v15h15v-8 M19 3l2 2-10 10-3 1 1-3z",
    phone:"M6 3h3l2 5-2.5 2.5a13 13 0 0 0 5 5L16 13l5 2v3a3 3 0 0 1-3 3A17 17 0 0 1 3 6a3 3 0 0 1 3-3Z",
    message:"M3 4h18v13H9l-6 4V4Z M7 9h10 M7 12h6",
    video:"M3 5h12v14H3z M15 10l6-4v12l-6-4Z",
    photo:"M3 7h4l2-3h6l2 3h4v13H3z M16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z"
  };
  function symbol(key) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    const path = document.createElementNS(ns, "path");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    path.setAttribute("d",symbols[key]);
    svg.append(path);
    return svg;
  }

  const review = $("clockReview");
  const finalReview = $("finalReview");
  function finalAnswer() {
    const {completed,feedback} = finalReview.elements;
    if (completed.value === "no") return {outcome:"not_completed"};
    if (completed.value !== "yes") return null;
    if (feedback.value === "satisfied") return {outcome:"satisfied"};
    const steps = $("concernSteps").value.trim();
    return feedback.value === "concerns" && steps && steps.length <= 2000 ? {outcome:"concerns",steps} : null;
  }
  function refreshReview() {
    const {completed,feedback} = finalReview.elements;
    const attended = completed.value === "yes";
    if (!attended) finalReview.querySelectorAll('[name="feedback"]').forEach(input => input.checked = false);
    $("customerFeedback").hidden = !attended;
    $("concernDetails").hidden = feedback.value !== "concerns";
    if ($("concernDetails").hidden) $("concernSteps").value = "";
    $("confirmClock").disabled = !finalReview.hidden && !finalAnswer();
  }
  finalReview.oninput = refreshReview;
  finalReview.onsubmit = event => event.preventDefault();
  const clockChoices = {
    clock_in: ["Clock in","start","This starts the clock for every assigned cleaner."],
    break_in: ["Start break","pause","This pauses work time for the whole team."],
    break_out: ["End break","start","This resumes work time for the whole team."],
    clock_out: ["Clock out","stop","This ends the team’s shift. You can still add photos and notes."]
  };
  function dismissReview() {
    review.close();
    finalReview.reset();
    finalReview.hidden = true;
    $("confirmClock").onclick = null;
    $("reviewVisit").textContent = "";
  }
  $("cancelClock").onclick = dismissReview;
  review.oncancel = event => { event.preventDefault(); dismissReview(); };
  function reviewClock(task, action, walkthroughStatus, commit, draft) {
    if (review.open) return;
    const [title, icon, effect] = clockChoices[action];
    const skipWalkthrough = action === "clock_in" && ["optional","skipped"].includes(walkthroughStatus);
    const pending = action === "clock_in" && walkthroughStatus === "pending";
    $("reviewIcon").replaceChildren(symbol(icon));
    const finishing = action === "clock_out";
    $("reviewTitle").textContent = finishing ? "Final walkthrough" :
      pending ? "The customer hasn’t approved the recommended plan yet." :
      skipWalkthrough ? "You haven’t completed the walkthrough yet." : title + "?";
    $("reviewVisit").textContent = task.name + "\n" + dayLabel(task) + " · " + task.time + " (New York)";
    const otherDay = action === "clock_in" && task.date !== dateKey(new Date());
    const explanation = pending ? "Do you want to clock in and start the team on the original plan while you wait?" :
      skipWalkthrough ? "This starts the team clock on the original booking." : effect;
    $("reviewEffect").textContent = (otherDay ? "This visit isn’t scheduled for today. " : "") + explanation;
    $("confirmClock").textContent = pending ? "Yes, clock in" : skipWalkthrough ? "Continue to clock in" : title;
    review.classList.toggle("skipWalkthrough",skipWalkthrough || pending);
    review.classList.toggle("pendingPlan",pending);
    review.classList.toggle("ending",action === "clock_out");
    finalReview.hidden = !finishing;
    if (finishing && draft) {
      finalReview.elements.completed.value = draft.outcome === "not_completed" ? "no" : "yes";
      finalReview.elements.feedback.value = draft.outcome;
      $("concernSteps").value = draft.steps || "";
    }
    refreshReview();
    $("confirmClock").onclick = event => {
      if (!review.open || event.detail > 1) return;
      const answer = finishing ? finalAnswer() : null;
      if (finishing && !answer) return;
      dismissReview();
      commit(pending ? true : answer);
    };
    review.showModal();
    review.scrollTop = 0;
  }
  function openWalkthrough(task) {
    const query = new URLSearchParams({taskId:task.taskId, visit:task.visit});
    location.assign("/visit-quote.html?" + query);
  }
  function visitRecord(task) {
    const panel = node("div", null, "visitRecord");
    const button = node("button", "View cleaner PDF", "visitLink");
    button.prepend(symbol("file"));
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
          const link = node("a", "Open PDF", "visitLink");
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
        button.replaceChildren(symbol("file"),"View cleaner PDF");
      }
    };
    return panel;
  }
  const media = window.createStaffMedia({
    api,node,
    onComplete(key) {
      if (current?.key === key) $("info").querySelector(".myWork")?.dispatchEvent(new Event("sync"));
    },
    onOpen(key) {
      const task = tasks.find(t=>t.key===key);
      if (task) {
        showTask(task);
        $("info").querySelector(".uploadPanel")?.scrollIntoView({block:"center"});
      }
    }
  });
  function workPanel(task, record) {
    const query = { taskId:task.taskId, visit:task.visit };
    const view = node("button", "View walkthrough", "visitLink");
    view.prepend(symbol("verify"));
    view.onclick = () => openWalkthrough(task);
    view.hidden = true;
    record.append(view);
    const contact = node("div",null,"customerContact");
    contact.hidden = true;
    record.prepend(contact);
    const panel = node("section",null,"myWork");
    const shift = node("section",null,"shiftHistory");
    shift.hidden = true;
    const clock = node("div",null,"clockCard");
    const status = node("strong","Loading team clock…");
    const timing = node("small");
    const icon = node("div",null,"clockSymbol");
    const description = node("div",null,"clockStatus");
    description.setAttribute("aria-live","polite");
    description.append(status,timing);
    icon.append(symbol("clock"));
    const message = node("small");
    message.setAttribute("role","status");
    const role = node("small",null,"shiftRole");
    const prep = node("section");
    prep.hidden = true;
    const actions = node("div", null, "workActions");
    const tools = node("div", null, "workTools");
    const photos = node("div",null,"workActions");
    const notes = node("textarea");
    notes.setAttribute("aria-label","Work note");
    notes.placeholder = "Add a work note…";
    notes.maxLength = 2000;
    notes.rows = 2;
    const log = node("div", null, "workLog");
    const history = node("details",null,"activity");
    const historyLabel = node("summary","Team activity");
    history.append(historyLabel,log);
    history.hidden = true;
    const active = () => current === task && panel.isConnected;
    const button = (title, run, primary = false) => {
      const b = node("button",title,primary ? "primary" : "workButton");
      b.type = "button";
      b.onclick = run;
      return b;
    };
    const report = (text, error = false) => {
      message.textContent = text;
      message.classList.toggle("error",error);
    };
    const labels = {clock_in:"Clocked in",break_in:"Break started",
      break_out:"Break ended",clock_out:"Clocked out",note:"Work note",before:"Before photo",after:"After photo",
      before_video:"Before video",after_video:"After video"};
    let work, saving = false, version = 0, retryReview, editing;
    const refreshClock = button("", () => load());
    refreshClock.setAttribute("aria-label","Refresh work status");
    refreshClock.title = "Refresh work status";
    refreshClock.append(symbol("refresh"));
    const head = node("div",null,"workHead");
    head.append(icon,description,refreshClock);
    const counts = {};
    const compose = node("details",null,"workNote");
    const addNote = node("summary","Add a work note");
    addNote.prepend(symbol("note"));
    compose.ontoggle = () => { if (compose.open) notes.focus(); };
    const save = button("Save note", () => {
      if (!notes.value.trim()) { notes.focus(); return report("Enter a note first.",true); }
      send("note");
    });
    const editor = node("div",null,"noteEditor");
    const revision = node("textarea");
    revision.maxLength = 2000;
    revision.setAttribute("aria-label","Edit work note");
    const editStatus = node("small");
    editStatus.setAttribute("role","status");
    const saveChanges = button("Save changes",() => {
      if (!revision.value.trim()) {
        editStatus.textContent = "Enter a note first.";
        return revision.focus();
      }
      send("edit_note");
    },true);
    const cancelEdit = button("Cancel",() => {
      editing = null;
      draw(work);
    });
    editor.append(revision,editStatus,cancelEdit,saveChanges);
    const uploads = media.panel(task.key);
    for (const action of ["before","after","before_video","after_video"]) {
      const video = action.endsWith("_video");
      const input = node("input");
      input.hidden = true;
      input.type = "file";
      input.accept = video ? "video/*" : "image/*";
      input.multiple = true;
      input.onchange = () => {
        const files = Array.from(input.files);
        input.value = "";
        if (!active() || !work?.canManage || work.closed || !files.length) return;
        try { media.add(task,uploads,work,action,files); report(""); }
        catch (err) { report(err.message,true); }
      };
      const add = button(labels[action] + "s", () => input.click());
      counts[action] = node("small");
      counts[action].setAttribute("aria-hidden","true");
      add.prepend(symbol(video ? "video" : "photo"));
      add.append(counts[action]);
      photos.append(input,add);
    }
    tools.hidden = true;
    compose.append(addNote,notes,save);
    tools.append(node("h3","Photos, videos & notes"),photos,
      node("small","Up to 200 photos and 10 videos each for before and after. Videos up to 60 seconds. Audio is removed.","mediaHint"),uploads,compose);
    const shiftPlan = node("div",null,"shiftPlan");
    shiftPlan.setAttribute("role","status");
    shiftPlan.hidden = true;
    clock.append(role,head,shiftPlan,actions);
    panel.append(clock,message,shift,tools,history,prep);
    async function toggleMedia(b, item, event) {
      const old = item.querySelector("img,video");
      const title = labels[event.action];
      if (old) { old.remove(); b.textContent = "View " + title.toLowerCase(); return; }
      b.disabled = true;
      try {
        const video = event.action.endsWith("_video");
        const result = await api(video ? "visit-video" : "visit-photo",null,{ ...query,eventId:event.id });
        if (!active() || !item.isConnected) return;
        if (video) {
          const player = node("video");
          player.controls = player.playsInline = true;
          player.setAttribute("aria-label",title);
          player.src = result.url;
          player.onerror = () => { player.remove(); b.textContent = "Reload video"; };
          b.textContent = "Hide video";
          item.append(player);
          return;
        }
        const img = node("img");
        img.alt = title;
        img.src = URL.createObjectURL(result);
        img.onload = img.onerror = () => URL.revokeObjectURL(img.src);
        item.append(img);
        b.textContent = "Hide photo";
      } catch (err) { report(err.message,true); }
      finally { b.disabled = false; }
    }
    function showContact({phone,email} = {}) {
      contact.replaceChildren();
      for (const [title,text] of [["Phone",phone],["Email",email]]) {
        if (!text) continue;
        const line = node("div");
        const value = node(title === "Phone" ? "strong" : "a", text);
        if (title === "Email") value.href = "mailto:" + encodeURIComponent(text).replace(/%40/g,"@");
        line.append(node("span",title),value);
        contact.append(line);
      }
      if (phone) {
        const group = node("div",null,"contactActions");
        for (const [title,channel,icon] of [["Calls","calls","phone"],["Text messages","texts","message"]]) {
          const action = node("button",title);
          action.prepend(symbol(icon));
          action.onclick = () => openContact(query,channel);
          group.append(action);
        }
        contact.append(group);
      } else closeContact();
      contact.hidden = !contact.childElementCount;
    }
    function showMyShift(events) {
      const heading = node("h3","My shift history");
      shift.replaceChildren(heading,node("small","New York time"));
      const list = node("ol");
      for (const event of events) {
        if (!Object.hasOwn(clockChoices,event.action)) continue;
        const at = new Date(event.at);
        const time = node("time",at.toLocaleDateString("en-US",{timeZone:zone,month:"short",day:"numeric"}) + " · " + timeLabel(at));
        time.dateTime = event.at;
        const line = node("li");
        line.append(node("span",labels[event.action]),time);
        list.append(line);
      }
      shift.append(list.childElementCount ? list : node("p","No clock entries for this shift yet."));
    }
    function draw(value) {
      const step = value.walkthrough;
      if (review.open && (!value.canManage || work?.lastClock !== value.lastClock || value.closed ||
        work?.walkthrough?.status !== step?.status)) {
        dismissReview();
        report("The team clock has changed. Review its current status before continuing.",true);
      }
      const plan = value.canManage && value.plan;
      const newlyApproved = (step || plan)?.status === "approved" && (work?.walkthrough || work?.plan)?.status !== "approved";
      if (plan?.status !== work?.plan?.status) {
        shiftPlan.hidden = !plan;
        shiftPlan.replaceChildren();
        if (plan) shiftPlan.append(node("strong",plan.title),node("small",plan.detail));
      }
      work = value;
      if (!work.canManage || work.closed || work.phase === "done") {
        editing = null;
        revision.value = "";
      }
      showContact(work.canManage === true ? work.customer : undefined);
      shift.hidden = work.canManage === true;
      if (shift.hidden) shift.replaceChildren();
      else showMyShift(work.events);
      // Visits marked as traveling in an older version still allow a normal clock-in.
      const phase = work.closed && work.phase !== "done" ? "closed" : work.phase === "traveling" ? "ready" : work.phase;
      const captions = {ready:"Not clocked in",working:"Clocked in",break:"On break",done:"Clocked out",closed:"Visit complete"};
      const icons = {ready:"clock",working:"start",break:"pause",done:"check",closed:"check"};
      const completed = ["matched","approved","kept"].includes(step?.status);
      role.textContent = work.canManage ? "Team clock · You’re the shift leader" : "My shift · View only";
      view.hidden = !work.canManage || !(work.canViewWalkthrough || completed || step?.status === "pending");
      icon.replaceChildren(symbol(step?.status === "required" ? "verify" :
        completed ? "check" : icons[phase]));
      clock.dataset.phase = phase;
      clock.classList.toggle("waiting", step?.status === "pending" || (!!step && !step.canStart && step.status !== "required"));
      status.textContent = step?.title || captions[phase];
      const last = work.events.find(event => event.id === work.lastClock);
      const since = last ? "Since " + timeLabel(new Date(last.at)) + " · " : "";
      const received = Date.now();
      function showTime() {
        const extra = phase === "working" ? Math.max(0, Math.floor((Date.now() - received) / 60000)) : 0;
        const minutes = value.workedMinutes + extra;
        const hours = Math.floor(minutes / 60);
        const elapsed = (hours ? hours + " hr " : "") + minutes % 60 + " min worked";
        if (!work.canManage) {
          timing.textContent = elapsed + " · Breaks excluded";
          return;
        }
        timing.textContent = phase === "ready" ? (step?.detail || "The shift leader will start the team clock.") :
          ["working","break"].includes(phase) ? since + elapsed :
          phase === "closed" && !minutes ? "" : elapsed + " · Breaks excluded";
      }
      clearInterval(clockTick);
      showTime();
      if (!work.closed && (phase !== "done" || work.canManage)) {
        clockTick = setInterval(() => {
          if (active() && !document.hidden && !refreshClock.disabled) load(true);
        },15000);
      }
      clock.querySelector(".checklistPrompt")?.remove();
      actions.replaceChildren();
      actions.hidden = !work.canManage;
      prep.hidden = !work.canManage || work.closed;
      prep.replaceChildren();
      if (!work.canManage) {
        clearChecklist();
        tools.hidden = history.hidden = true;
        log.replaceChildren();
        notes.value = "";
        retryReview = null;
        return;
      }
      if (!work.closed) {
        prep.append(node("h3","Visit preparation"));
        for (const [key,text] of [["access","Review access instructions"],["supplies","Check supplies and equipment"],["arrival","Review the arrival plan"]]) {
          const label = node("label"), box = node("input");
          box.type = "checkbox";
          box.checked = !!work.preparation?.[key];
          box.onchange = () => {
            const next = box.checked;
            box.checked = !next;
            send("prep",key + (next ? ":1" : ":0"));
          };
          label.append(box,text);
          prep.append(label);
        }
      }
      function action(key) {
        const [title,mark] = clockChoices[key];
        const control = button(title, () => {
          const expected = work.lastClock;
          reviewClock(task,key,step?.status,answer => {
            if (active() && expected === work.lastClock) send(key,answer);
          },retryReview);
          retryReview = null;
        }, key !== "clock_out");
        control.prepend(symbol(mark));
        actions.append(control);
      }
      if ((phase === "working" && work.checklistStatus !== "submitted") ||
          (phase === "done" && work.checklistStatus === "submitted")) {
        const text = work.checklistStatus === "submitted" ? "View checklist report" :
          work.checklistStatus === "draft" ? "Resume checklist" : work.checklistStatus === "outdated" ? "Check updated plan" : "Finish checklist";
        const checklist = button(text,() => openChecklist(query),true);
        checklist.prepend(symbol("verify"));
        actions.append(checklist);
      }
      if (phase === "ready" && step?.canStart) action("clock_in");
      const optional = step?.status === "optional";
      if (phase === "ready" && step && (optional || (!step.canStart && step.status !== "outdated"))) {
        const check = button(optional || step.status === "required" ? "Start walkthrough" : "View walkthrough",
          () => openWalkthrough(task), !optional);
        if (optional) check.classList.add("optionalWalkthrough");
        check.prepend(symbol("verify"));
        actions.append(check);
      }
      if (phase === "working" && work.checklistStatus !== "submitted") {
        const prompt = node("small","Submit the checklist to unlock clock-out.","checklistPrompt");
        actions.after(prompt);
      }
      if (newlyApproved) refresh();
      if (phase === "working") {
        action("break_in");
        if (work.checklistStatus === "submitted") action("clock_out");
      }
      if (phase === "break") action("break_out");
      tools.hidden = work.closed;
      for (const stage of Object.keys(counts)) {
        counts[stage].textContent = work.events.filter(e=>e.action === stage).length || "";
      }
      const events = work.events.filter(e => Object.hasOwn(labels,e.action));
      history.hidden = !events.length;
      historyLabel.textContent = "Team activity (" + events.length + ")";
      const refocus = document.activeElement === revision;
      log.replaceChildren();
      for (const event of events.reverse()) {
        const item = node("div");
        const at = new Date(event.at);
        const when = at.toLocaleDateString("en-US",{timeZone:zone,month:"short",day:"numeric"}) + " · " + timeLabel(at);
        if (Object.hasOwn(counts,event.action)) {
          const b = button("View " + labels[event.action].toLowerCase(), () => toggleMedia(b,item,event));
          item.append(b);
        } else item.append(node("strong",labels[event.action]));
        item.append(node("small",when));
        if (event.action === "note") {
          if (editing?.id === event.id) {
            item.append(editor);
            if (editing.note !== event.note) editStatus.textContent = "This note changed. Cancel to see the latest version.";
          } else {
            item.append(node("p",event.note));
            if (!editing && !work.closed && work.phase !== "done") {
              item.append(button("Edit note",() => {
                if (saving) return;
                editing = event;
                revision.value = event.note;
                editStatus.textContent = "";
                draw(work);
                revision.focus();
              }));
            }
          }
        }
        if (event.finalWalkthrough) {
          const {outcome,steps} = event.finalWalkthrough;
          item.append(node("p",outcome === "not_completed" ? "No final walkthrough" :
            outcome === "satisfied" ? "Final walkthrough · Customer satisfied" : "Final walkthrough · Customer had concerns"));
          if (steps) item.append(node("p",steps));
        }
        log.append(item);
      }
      if (refocus && editing) revision.focus({preventScroll:true});
    }
    async function load(quiet = false) {
      if (saving) return;
      const attempt = ++version;
      refreshClock.disabled = true;
      try {
        const value = await api("visit-work", null, query);
        if (attempt !== version || !active()) return;
        if (!quiet) report("");
        if (!work || JSON.stringify(value) !== JSON.stringify(work)) draw(value);
      } catch (error) {
        if (attempt === version && active()) report(error.message,true);
      } finally { if (attempt === version) refreshClock.disabled = false; }
    }
    let queuedRefresh = false;
    async function send(action,answer) {
      if (!active() || saving || !work?.canManage || work.closed) return;
      saving = true;
      ++version;
      const disable = value => {
        panel.querySelectorAll(".clockCard button,.workNote button,textarea,input[type=checkbox]").forEach(el => el.disabled = value);
        // Saving redraws the log and detaches this reusable editor.
        revision.disabled = saveChanges.disabled = cancelEdit.disabled = value;
      };
      disable(true);
      try {
        report("Saving…");
        const body = {id:crypto.randomUUID(), action, lastClock:work.lastClock};
        if (action === "clock_in" && answer === true) body.confirmPending = true;
        if (action === "clock_out") body.finalWalkthrough = answer;
        if (action === "note") body.note = notes.value.trim();
        if (action === "edit_note") {
          body.noteId = editing.id;
          body.previousNote = editing.note;
          body.note = revision.value.trim();
          editStatus.textContent = "Saving…";
        }
        if (action === "prep") body.note = answer;
        const value = await api("visit-work",body,query);
        if (!active()) return;
        if (action === "note") { notes.value = ""; compose.open = false; history.open = true; }
        if (action === "edit_note") { editing = null; revision.value = ""; }
        draw(value);
        report(action === "note" || action === "edit_note" ? "Note saved." : "");
      } catch (err) {
        if (action === "clock_out") retryReview = answer;
        if (action === "edit_note") editStatus.textContent = err.message;
        report(err.message,true);
        queuedRefresh = true;
      } finally {
        saving = false;
        disable(false);
        if (active() && clockChoices[action]) refreshClock.focus({preventScroll:true});
        if (queuedRefresh && active()) { queuedRefresh = false; load(true); }
      }
    }
    panel.addEventListener("sync", () => { if (saving) queuedRefresh = true; else load(true); });
    load();
    return panel;
  }
  function showTask(task) {
    clearInterval(clockTick);
    dismissReview();
    clearRecord();
    current = task;
    $("taskTitle").textContent = task.name;
    $("taskType").textContent = task.kind === "booking" ? "Visit details" : "Walkthrough";
    const info = $("info");
    const appointment = node("div",null,"appointment");
    const meta = (name, text) => {
      const line = node("div");
      line.append(symbol(name),node("span",text,name === "clock" ? "scheduledLength" : ""));
      appointment.append(line);
    };
    info.replaceChildren();
    if (task.service) info.append(node("p", task.service, "serviceName"));
    meta("calendar",[dayLabel(task),task.time,"New York time"].filter(Boolean).join(" · "));
    meta("clock",duration(task.minutes,true));
    if (task.kind === "walkthrough" && task.status) appointment.append(node("p",task.status));
    if (task.address) {
      const link = node("a");
      link.append(symbol("pin"),node("span",task.address));
      link.href = "https://maps.apple.com/?daddr=" + encodeURIComponent(task.address);
      link.target = "_blank";
      link.rel = "noreferrer";
      appointment.append(link);
    }
    info.append(appointment);
    if (task.kind === "booking") {
      const record = visitRecord(task);
      info.append(record, workPanel(task,record));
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
  document.addEventListener("visibilitychange", () => { if (!document.hidden && employeeId) { refresh(); checkDecisions(); } });
  window.addEventListener("pageshow", event => { if (event.persisted && employeeId) refresh(); });
  try {
    const id = sessionStorage.getItem(sessionKey);
    if (/^IMAN-[0-9]{6}$/.test(id)) openDesk(id);
  } catch {}
})();
