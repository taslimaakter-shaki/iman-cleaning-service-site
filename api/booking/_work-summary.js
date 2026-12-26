const db = require("./_additional-store");
const clockTypes = new Set(["clock_in","clock_out","break_in","break_out"]);
const invalid = () => db.fail("Check the team's recorded times and submitted checklist in Staff Desk before sending the invoice.");
const clean = value => typeof value === "string" ? value.trim() : "";
const minute = ms => Math.floor(ms/60000);

// Preserve event order and compute elapsed time from actual instants. Never
// multiply by the number of team members or use estimated or billable hours.
function timing(events) {
  const clocks = (events || []).filter(e => clockTypes.has(e.action));
  if (clocks.length < 2 || clocks[0].action !== "clock_in" || clocks.at(-1).action !== "clock_out" ||
      clocks.length % 2) throw invalid();
  const times = clocks.map(e => Date.parse(e.at));
  if (times.some((t,i) => !Number.isFinite(t) || (i && t < times[i-1]))) throw invalid();
  const breaks = [];
  let pause = 0;
  for (let i=1;i<times.length-1;i+=2) {
    if (clocks[i].action !== "break_in" || clocks[i+1].action !== "break_out") throw invalid();
    const span = times[i+1]-times[i];
    pause += span;
    breaks.push({start:times[i],end:times[i+1],minutes:minute(span)});
  }
  return {start:times[0],end:times.at(-1),breaks,breakMinutes:minute(pause),
    workMinutes:minute(times.at(-1)-times[0]-pause)};
}

// This is the only projection of a private work row used by the PDF. Never
// serialize the report itself, the walkthrough, work notes, media or roster.
function visit(row) {
  const report = row.completion;
  if (row.phase !== "done" || !report?.submittedAt || report.outdated || report.customerSummary !== true ||
      !report.sections?.length) throw invalid();
  const rooms = report.sections.map(room => {
    let pending = 0, total = 0;
    const groups = room.groups.map(group => ({
      title:clean(group.title),
      tasks:group.tasks.map(task => {
        const status = report.answers?.[task.id];
        if (!["complete","incomplete"].includes(status) || !clean(task.label)) throw invalid();
        if (status === "incomplete") pending++;
        total++;
        return {label:clean(task.label),done:status === "complete"};
      })
    }));
    const reason = pending ? clean(report.reasons?.[room.id]) : "";
    if (!total || (pending && !reason)) throw invalid();
    return {title:clean(room.title),groups,total,pending,reason};
  });
  return {number:row.visit,service:clean(report.service),clock:timing(row.events),rooms};
}

function data(booking,rows) {
  const current = rows.filter(row => row.completion?.customerSummary || row.completion?.submittedAt);
  if (!current.length) return null; // No customer report for legacy or non-Staff Desk work.
  const expected = booking.estimate?.secondVisitSchedule ? 2 : 1;
  const ordered = [...current].sort((a,b) => a.visit-b.visit);
  if (ordered.length !== expected || ordered.some((row,i)=>row.visit !== i+1)) throw invalid();
  return {order:clean(String(booking.estimate?.orderNumber || booking.id)),
    customer:clean(booking.client_name),visits:ordered.map(visit)};
}

async function load(booking, {beforeCompletion=false}={}) {
  const key = encodeURIComponent(booking.id);
  const rows = await db.request("staff_desk_visit_work?booking_id=eq."+key+"&select=visit,phase,events,completion&order=visit.asc");
  if (rows.some(row=>["working","break"].includes(row.phase))) {
    throw db.fail("The shift leader must submit the checklist and clock out before you complete this booking.");
  }
  if (rows.some(row=>row.completion && !row.completion.submittedAt)) throw invalid();
  const result = data(booking,rows);
  if (beforeCompletion && !result && !rows.some(row=>row.phase==="done")) {
    const assigned = await db.request("staff_desk_assignments?kind=eq.booking&task_id=eq."+key+"&select=leader_id");
    if (assigned.some(a=>a.leader_id)) throw db.fail("This Staff Desk booking needs a completed team shift and checklist before you can finish it.");
  }
  return result;
}

async function attachment(booking) {
  const summary = await load(booking);
  return summary ? require("./_work-summary-pdf").build(summary) : null;
}

module.exports = {timing,data,load,attachment};
