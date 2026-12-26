(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const native = window.webkit?.messageHandlers?.visitContact;
  const query = new URLSearchParams({operation:"visit-contact",taskId:params.get("taskId"),visit:params.get("visit") || "1"});
  const date = new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",month:"short",day:"numeric",year:"numeric",hour:"numeric",minute:"2-digit"});
  const list = $("items"), pane = $("history"), draft = $("draft");
  let channel = params.get("channel") === "calls" ? "calls" : "texts";
  let contact = "", next = 0, requestId = 0, busy = false, sending = false, active = null, locked = false;
  const node = (tag,text) => {
    const element = document.createElement(tag);
    element.textContent = text;
    return element;
  };
  function notify(message, error = false) {
    $("notice").className = error ? "error" : "";
    $("notice").textContent = message;
  }
  function controls() {
    for (const key of ["texts","calls"]) $(key).setAttribute("aria-pressed",String(channel === key));
    $("refresh").disabled = busy || locked;
    $("older").disabled = busy;
    $("calling").hidden = !active;
    $("dial").hidden = !contact || !!active || channel !== "calls";
    $("compose").hidden = !contact || channel !== "texts";
    $("send").disabled = sending || !draft.value.trim();
    draft.readOnly = sending;
  }
  function lock() {
    locked = true;
    requestId++;
    contact = draft.value = $("number").textContent = "";
    $("name").textContent = "Contact unavailable";
    list.replaceChildren();
    $("older").hidden = $("empty").hidden = true;
    if (active) finish(active);
    controls();
    notify("Reopen the visit to check your access.",true);
  }
  async function api(body) {
    if (locked) throw Error();
    const payload = JSON.stringify(body);
    let data;
    if (native) {
      data = JSON.parse(await native.postMessage(payload));
    } else {
      const result = await fetch("/api/crm/staff-desk?" + query,{
        method:"POST", body:payload, cache:"no-store", credentials:"same-origin",
        headers:{"Content-Type":"application/json","X-Staff-Desk":"web",
          "X-Employee-Id":sessionStorage.getItem("iman.staff.employeeId") || ""}
      });
      if ([401,403,404,409].includes(result.status)) lock();
      data = await result.json();
      if (!result.ok && !data.error) throw Error();
    }
    if (data.error || locked) {
      if (native && data.error && ![400,429,502,503].includes(data.status)) lock();
      throw Error(data.error);
    }
    return data;
  }

  function item(row) {
    const entry = document.createElement("li");
    const incoming = row.direction === "inbound";
    const stamp = date.format(new Date(row.at));
    if (channel === "texts") {
      entry.className = "sms " + row.direction;
      entry.append(node("p",row.text),node("time",(incoming ? "Customer" : "IMAN") + " · " + stamp));
    } else {
      entry.className = "call";
      const info = document.createElement("div");
      const seconds = row.durationSeconds;
      const duration = seconds ? " · " + Math.floor(seconds/60) + "m " + seconds%60 + "s" : "";
      const status = row.status.replace(/[-_]/g," ");
      info.append(node("strong",incoming ? "↙ Incoming" : "↗ Outgoing"),
        node("small",status.charAt(0).toUpperCase() + status.slice(1) + duration));
      entry.append(info,node("time",stamp));
    }
    return entry;
  }
  async function historyPage(older = false, quiet = false) {
    if (locked) return;
    const id = ++requestId;
    busy = true;
    controls();
    try {
      const result = await api({action:"history",channel,offset:older ? next : 0});
      if (id !== requestId) return;
      if (!result.contact || (contact && result.contact !== contact)) return lock();
      contact = result.contact;
      $("name").textContent = result.customerName;
      $("number").textContent = result.phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");
      const texts = channel === "texts";
      const height = pane.scrollHeight;
      const atBottom = height - pane.clientHeight - pane.scrollTop < 48;
      const rows = result.items.map(item);
      if (!older) list.replaceChildren();
      if (texts) list.prepend(...rows.reverse());
      else list.append(...rows);
      next = result.next;
      $("empty").hidden = !!list.childElementCount || result.more;
      $("empty").textContent = texts ? "No text messages yet." : "No calls yet.";
      $("older").hidden = !result.more;
      $("older").textContent = texts ? "Show earlier messages" : "Show earlier calls";
      if (texts) pane.prepend($("older"));
      else pane.append($("older"));
      if (texts && older) pane.scrollTop += pane.scrollHeight - height;
      else if (texts && (!quiet || atBottom)) pane.scrollTop = pane.scrollHeight;
      else if (!older && !quiet) pane.scrollTop = 0;
      if ($("notice").dataset.refreshError) {
        delete $("notice").dataset.refreshError;
        notify("");
      }
    } catch (error) {
      if (id !== requestId) return;
      if (!list.childElementCount) $("empty").hidden = true;
      notify(error.message || "Couldn’t load history. Tap Refresh to try again.",true);
      $("notice").dataset.refreshError = "true";
    } finally {
      if (id === requestId) { busy = false; controls(); }
    }
  }
  for (const key of ["calls","texts"]) $(key).onclick = () => {
    if (locked || channel === key) return;
    channel = key;
    list.replaceChildren();
    $("older").hidden = true;
    $("empty").hidden = false;
    $("empty").textContent = "Loading history…";
    notify("");
    historyPage();
  };
  $("older").onclick = () => historyPage(true);
  $("refresh").onclick = () => historyPage();
  draft.oninput = controls;
  $("compose").onsubmit = async event => {
    event.preventDefault();
    const message = draft.value.trim();
    if (!contact || !message || sending || channel !== "texts") return;
    sending = true;
    controls();
    notify("Sending…");
    try {
      await api({action:"text",message,contact});
      draft.value = "";
      notify("Text sent from IMAN.");
      await historyPage();
    } catch (error) {
      if (!locked) notify(error.message || "Check the conversation before sending again.",true);
    } finally { sending = false; controls(); }
  };

  function finish(session, message = "Call ended.", error = false) {
    if (active !== session) return;
    active = null;
    clearInterval(session.timer);
    session.call?.disconnect();
    session.device?.destroy();
    controls();
    if (locked) return;
    notify(message,error);
    historyPage();
  }
  $("end").onclick = () => { if (active) finish(active); };
  $("mute").onclick = () => {
    const call = active?.call;
    if (!call) return;
    call.mute(!call.isMuted());
    $("mute").textContent = call.isMuted() ? "Unmute" : "Mute";
  };
  $("dial").onclick = async () => {
    if (active || !contact || locked || channel !== "calls") return;
    if (!window.ImanTwilioVoice?.Device || !navigator.mediaDevices?.getUserMedia) {
      return notify("Calling is unavailable on this device. Check microphone access or try another browser.",true);
    }
    const session = active = {};
    controls();
    notify("");
    $("mute").disabled = true;
    $("mute").textContent = "Mute";
    $("state").textContent = "Connecting…";
    const failed = () => finish(session,"Couldn’t connect. Check your microphone permission and connection.",true);
    try {
      const {token} = await api({action:"call",contact});
      if (active !== session) return;
      session.device = new window.ImanTwilioVoice.Device(token,{logLevel:1});
      session.device.on("error",failed);
      const call = await session.device.connect();
      if (active !== session) { call.disconnect(); return; }
      session.call = call;
      $("state").textContent = "Calling…";
      call.on("accept",() => {
        if (active !== session) return;
        $("mute").disabled = false;
        const started = Date.now();
        const elapsed = () => {
          const seconds = Math.floor((Date.now()-started)/1000);
          $("state").textContent = "Connected · " + Math.floor(seconds/60) + ":" + String(seconds%60).padStart(2,"0");
        };
        elapsed();
        session.timer = setInterval(elapsed,1000);
      });
      for (const event of ["disconnect","reject","cancel"]) call.on(event,() => finish(session));
      call.on("error",failed);
    } catch (error) {
      if (!session.device && error.message) finish(session,error.message,true);
      else failed();
    }
  };
  function dismiss() {
    if (active && !window.confirm("End this call and return to the visit?")) return;
    if (sending || (draft.value.trim() && !window.confirm("Discard your unsent message?"))) return;
    if (active) finish(active);
    if (parent !== window) parent.postMessage("close-contact",location.origin);
    else location.assign("/staff-desk");
  }
  $("done").hidden = !!native;
  $("done").onclick = dismiss;
  window.addEventListener("message", event => {
    if (event.source === parent && event.origin === location.origin && event.data === "dismiss-contact") dismiss();
  });
  window.addEventListener("keydown",event => { if (!native && event.key === "Escape") dismiss(); });
  window.addEventListener("pagehide",lock);
  document.addEventListener("visibilitychange",() => {
    if (!document.hidden && !busy) historyPage(false,true);
  });
  setInterval(() => {
    if (!document.hidden && !busy && !sending && !locked && next <= 30) historyPage(false,true);
  },15000);
  historyPage();
})();
