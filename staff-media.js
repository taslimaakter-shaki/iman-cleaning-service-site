// One upload queue for the current Staff Desk session, independent of the visit dialog.
window.createStaffMedia = function ({api, node, onComplete, onOpen}) {
  const groups = new Map();
  const overview = document.getElementById("uploads");
  const active = job => !job.saved && !job.error;
  const video = action => action.endsWith("_video");
  const pending = () => [...groups.values()].some(group => group.jobs.some(active));
  const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
  let running = false;
  function check(signal) { if (signal.aborted) throw Error("Upload cancelled."); }
  function release(job) {
    if (job.preview) URL.revokeObjectURL(job.preview);
    job.preview = job.file = job.blob = null;
  }
  function remove(group) {
    group.controller.abort();
    group.jobs.forEach(release);
    groups.delete(group.task.key);
    group.panel.replaceChildren();
    renderOverview();
  }
  function renderOverview() {
    overview.replaceChildren();
    for (const group of groups.values()) {
      if (group.jobs.every(job => job.saved)) continue;
      const link = node("button",group.task.name + " · " + group.summary.textContent,"uploadLink");
      link.type = "button";
      link.onclick = () => onOpen(group.task.key);
      overview.append(link);
    }
  }
  function render(group) {
    const {jobs,summary,panel,strip,bar,errors} = group;
    const count = jobs.filter(job => job.saved).length;
    const failed = jobs.filter(job => job.error);
    const working = jobs.some(active);
    summary.textContent = count + " of " + jobs.length + " uploaded" + (failed.length ? " · " + failed.length + " failed" : "");
    bar.max = jobs.length;
    bar.value = count;
    group.hint.textContent = working ? "Keep Staff Desk open. You can leave this visit while files upload." : "";
    strip.replaceChildren();
    for (const job of jobs.filter(job => job.preview && !job.saved).slice(0,6)) {
      const img = node("img");
      img.src = job.preview;
      img.alt = job.file.name;
      strip.append(img);
    }
    errors.replaceChildren();
    if (failed.length) {
      errors.append(node("small",failed[0].file.name + " · " + failed[0].error,"error"));
      const retry = node("button","Retry failed uploads","workButton");
      retry.type = "button";
      retry.onclick = () => {
        failed.forEach(job => { job.error = ""; });
        render(group);
        run();
      };
      errors.append(retry);
    }
    if (!working) {
      const done = node("button",failed.length ? "Dismiss failed files" : "Done","workButton");
      done.type = "button";
      done.onclick = () => remove(group);
      errors.append(done);
    }
    if (!panel.firstChild) panel.append(summary,bar,strip,group.hint,errors);
    renderOverview();
  }
  function add(task, panel, work, action, files) {
    let group = groups.get(task.key);
    if (group && group.jobs.every(job => job.saved)) { remove(group); group = null; }
    const ids = new Set(work.events.filter(e=>e.action===action).map(e=>e.id));
    for (const job of group?.jobs || []) if (job.action===action) ids.add(job.id);
    const limit = video(action) ? 10 : 200;
    if (ids.size + files.length > limit) {
      throw Error("Select up to " + Math.max(0,limit-ids.size) + " more " + (video(action) ? "videos" : "photos") + " for this stage.");
    }
    if (!group) {
      group = {task,panel,query:{taskId:task.taskId,visit:task.visit},jobs:[],controller:new AbortController(),
        summary:node("strong"),bar:node("progress"),hint:node("small"),strip:node("div",null,"previewStrip"),errors:node("div",null,"uploadResult")};
      group.summary.setAttribute("role","status");
      group.bar.setAttribute("aria-label","Files uploaded");
      groups.set(task.key,group);
    }
    for (const file of files) group.jobs.push({id:crypto.randomUUID(),file,action});
    render(group);
    run();
  }
  async function photoData(job,group) {
    const image = new Image();
    image.src = URL.createObjectURL(job.file);
    try {
      await image.decode();
      check(group.controller.signal);
      const scale = Math.min(1,1600 / Math.max(image.naturalWidth,image.naturalHeight));
      const canvas = node("canvas");
      canvas.width = Math.max(1,Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
      const ctx = canvas.getContext("2d",{alpha:false});
      ctx.fillStyle = "white";
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const thumb = node("canvas");
      thumb.width = 128;
      thumb.height = Math.max(1,Math.round(canvas.height / canvas.width * 128));
      thumb.getContext("2d").drawImage(canvas,0,0,thumb.width,thumb.height);
      if (job.preview) URL.revokeObjectURL(job.preview);
      job.preview = URL.createObjectURL(await jpeg(thumb,.65));
      render(group);
      for (const quality of [.77,.64,.45]) {
        const blob = await jpeg(canvas,quality);
        if (blob && blob.size <= 2621440) return blob;
      }
      throw Error();
    } catch { throw Error("Choose a smaller image or try a JPEG."); }
    finally { URL.revokeObjectURL(image.src); }
  }
  const jpeg = (canvas,quality) => new Promise(resolve => canvas.toBlob(resolve,"image/jpeg",quality));

  // Lazy-load the codec module only when a cleaner picks a video. No audio, GPS or descriptive tags.
  async function clip(file,signal) {
    const M = await import("/assets/mediabunny-1.66.8.min.mjs");
    const input = new M.Input({source:new M.BlobSource(file),formats:M.ALL_FORMATS});
    let cancel;
    try {
      const track = await input.getPrimaryVideoTrack();
      if (!track) throw Error();
      const seconds = await input.computeDuration();
      if (!(seconds > 0 && seconds <= 60)) throw RangeError("Choose a clip up to 60 seconds.");
      const width = await track.getDisplayWidth(), height = await track.getDisplayHeight();
      const scale = Math.min(1,1280 / Math.max(width,height),720 / Math.min(width,height));
      const even = n => Math.max(2,Math.round(n * scale / 2) * 2);
      const output = new M.Output({format:new M.Mp4OutputFormat(),target:new M.BufferTarget()});
      // Small phone MP4s can be remuxed without degrading them a second time.
      const passthrough = await track.getCodec() === "avc" && scale === 1 && file.size <= seconds * 240000;
      const conversion = await M.Conversion.init({
        input,output,tracks:"primary",tags:{},audio:{discard:true},
        video:passthrough ? {codec:"avc"} : {codec:"avc",width:even(width),height:even(height),fit:"contain",
          bitrate:1800000,forceTranscode:true,allowTransformationMetadata:false},
        showWarnings:false
      });
      if (!conversion.isValid) throw Error();
      check(signal);
      cancel = () => conversion.cancel().catch(()=>{});
      signal.addEventListener("abort",cancel,{once:true});
      await conversion.execute();
      const blob = new Blob([output.target.buffer],{type:"video/mp4"});
      if (!blob.size || blob.size > 25165824) throw RangeError("Select a shorter clip under 24 MB after compression.");
      return blob;
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw Error("Couldn’t convert this video. Try an H.264 MP4 or another browser.");
    } finally {
      if (cancel) signal.removeEventListener("abort",cancel);
      input.dispose();
    }
  }
  async function retry(signal, fn) {
    for (let i=0;;i++) {
      check(signal);
      try { return await fn(); }
      catch (err) {
        if (i >= 2 || (err.status && err.status < 500 && err.status !== 408)) throw err;
        await delay(i ? 1800 : 500);
      }
    }
  }
  async function transfer(job,group,slot) {
    if (slot.saved) return;
    const signal = group.controller.signal;
    const url = new URL(slot.url);
    if (url.origin !== "https://heapwshoauohspyoldkn.supabase.co" || !url.pathname.startsWith("/storage/v1/object/upload/sign/")) {
      throw Error("Invalid upload link.");
    }
    let sent = false;
    await retry(signal,async () => {
      if (!sent) {
        const timer = new AbortController();
        const stop = () => timer.abort();
        const timeout = setTimeout(stop,video(job.action) ? 180000 : 45000);
        signal.addEventListener("abort",stop,{once:true});
        try {
          const res = await fetch(url,{method:"PUT",headers:{"Content-Type":job.blob.type},
            body:job.blob,credentials:"omit",redirect:"error",signal:timer.signal});
          // A previous PUT may have succeeded before the device lost its response.
          if (!res.ok && ![400,409].includes(res.status)) throw Error("Upload interrupted. Check your connection.");
          sent = res.ok;
        } finally {
          signal.removeEventListener("abort",stop);
          clearTimeout(timeout);
        }
      }
      check(signal);
      const result = await api("visit-work",{media:"complete",action:job.action,ids:[job.id]},group.query);
      if (!result.saved) throw Error("Couldn’t verify upload.");
    });
  }
  async function run() {
    if (running) return;
    running = true;
    try {
      while (pending()) {
        const group = [...groups.values()].find(g=>g.jobs.some(active));
        const action = group.jobs.find(active).action;
        const batch = group.jobs.filter(j=>active(j) && j.action===action).slice(0,video(action) ? 1 : 4);
        const {signal} = group.controller;
        const signed = retry(signal,()=>api("visit-work",{media:"prepare",action,ids:batch.map(j=>j.id)},group.query))
          .catch(error=>({error}));
        await Promise.all(batch.map(async job=>{
          try {
            job.blob ||= video(action) ? await clip(job.file,signal) : await photoData(job,group);
            const slots = await signed;
            if (slots.error) throw slots.error;
            const slot = slots.uploads?.find(x=>x.id===job.id);
            if (!slot) throw Error("Couldn’t prepare upload.");
            await transfer(job,group,slot);
            job.saved = true;
            release(job);
          } catch (error) {
            job.error = error.message || "Upload interrupted.";
            if (signal.aborted) release(job);
          }
          if (!signal.aborted) render(group);
        }));
        if (!signal.aborted && !group.jobs.some(active)) onComplete(group.task.key);
      }
    } finally { running = false; }
  }
  window.addEventListener("beforeunload",event=>{
    if (pending()) { event.preventDefault(); event.returnValue = ""; }
  });
  return {
    add,
    panel:key=>groups.get(key)?.panel || node("div",null,"uploadPanel"),
    retain:tasks=>{ for (const group of groups.values()) if (!tasks.some(t=>t.key===group.task.key)) remove(group); },
    clear:()=>{ for (const group of groups.values()) remove(group); }
  };
};
