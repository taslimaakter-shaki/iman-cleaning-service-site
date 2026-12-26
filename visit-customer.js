"use strict";
// Customer review receives the two totals and changed answers only.
function createCustomerReview({esc, money, duration}) {
  const paths = {
    stars: "M10 4c-1 6-2 7-8 8 6 1 7 2 8 8 1-6 2-7 8-8-6-1-7-2-8-8Zm9-2v6m-3-3h6m-3 12v5m-2.5-2.5h5",
    calendar: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18M9 15.5l2 2 4-4",
    clock: "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM12 6.5V12l3.5 2",
    right: "M4 12h16m-6-6 6 6-6 6",
    down: "m6 9 6 6 6-6",
    close: "M6 6l12 12M6 18 18 6",
    bed: "M2 19v-7q0-2 2-2h16q2 0 2 2v7M2 16h20M4 10V6q0-2 2-2h12q2 0 2 2v4M7 10V8h4v2m2 0V8h4v2",
    pets: "M6 15c2-1 3-5 6-5s4 4 6 5c4 3 0 8-3 6-2-1-4-1-6 0-3 2-7-3-3-6Zm0-5a2 2.6-18 1 1-4 1 2 2.6-18 1 1 4-1Zm5-5a2 2.8 0 1 1-4 0 2 2.8 0 1 1 4 0Zm6 0a2 2.8 0 1 1-4 0 2 2.8 0 1 1 4 0Zm5 6a2 2.6 18 1 1-4-1 2 2.6 18 1 1 4 1Z",
    home: "m2 11 10-8 10 8m-17-2v12h5v-7h4v7h5V9",
    check: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM8 12l3 3 5-6",
    card: "M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2ZM2 10h20M6 15h3",
    phone: "M7.5 3H4a2 2 0 0 0-2 2c.5 9 8 16.5 17 17a2 2 0 0 0 2-2v-3.5l-5-2-2 2a15 15 0 0 1-6.5-6.5l2-2Z"
  };
  const icon = name => '<svg class="plan-icon plan-icon-' + name + '" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[name] + '"/></svg>';
  const contact = '<a class="call-iman" href="tel:+19292321930" aria-label="Call IMAN Cleaning at 929-232-1930">' + icon("phone") + 'Call us</a>';

  function difference({original, revised}) {
    const cost = revised.total - original.total, minutes = revised.minutes - original.minutes;
    if (!cost && !minutes) return "We updated the cleaning details. Your price and cleaning time stay the same.";
    const amount = '<strong>' + money(Math.abs(cost)) + '</strong>';
    const timeDelta = duration(Math.abs(minutes)).replace(/ min$/, Math.abs(minutes) % 60 === 1 ? " minute" : " minutes");
    if (minutes > 0 && cost > 0) return "After our walkthrough, we recommend adding <strong>" +
      timeDelta + "</strong> for an extra " + amount + ".";
    const time = minutes ? '<strong>' + timeDelta + (minutes > 0 ? " more" : " less") + '</strong>' : "the same cleaning time";
    const price = cost ? amount + (cost > 0 ? " more" : " less") : "no price change";
    return "Our recommendation means " + time + " and " + price + ".";
  }

  // Preserve every answer in the expanded rows. Use a short summary for related questions.
  function updates(changes) {
    if (!changes.length) return "";
    const groups = new Map();
    const multiple = changes.some(c => /^Unit \d+ · /.test(c.label) && !c.label.startsWith("Unit 1 · "));
    for (const change of changes) {
      const parts = change.label.split(" · ");
      const pets = parts[0] === "Pets";
      const unit = parts[0] === "Unit 1" && !multiple ? "" : parts[0] + " · ";
      const bedroom = /^Bedrooms?$|^Bedroom \d+$/.test(parts[1]);
      const title = pets ? "Pets" : bedroom ? unit + "Bedrooms" :
        parts.length > 1 ? unit + parts[1] : parts[0];
      if (!groups.has(title)) groups.set(title,{title, iconName:pets ? "pets" : bedroom ? "bed" : "home", rows:[]});
      let label = parts.slice(1).join(" · ") || title;
      if (parts.length === 3 && parts[2].startsWith(parts[1] + " ")) label = parts[2];
      if (pets) {
        label = parts.at(-1);
        if (/^Do any pets/.test(label)) label = "Pets at home";
        if (/^Will all pets/.test(label)) label = "Pets secured during cleaning";
        if (/^What kind of pets/.test(label)) label = "Pet type";
      }
      groups.get(title).rows.push({...change,label,heading:pets || parts.length === 1 ? label : unit + label});
    }
    const changeText = (a,b) => '<span class="plan-values">' +
      (a !== "—" ? '<span class="was"><span class="sr-only">Originally </span>' + esc(a) + '</span>' + icon("right") : '') +
      '<strong><span class="sr-only">Updated to </span>' + (b === "—" ? "Removed" : esc(b)) + '</strong></span>';
    function overview({rows,iconName}) {
      if (iconName === "pets") {
        const field = label => rows.find(row => row.label === label);
        const pets = side => {
          if (field("Pets at home")?.[side] === "No") return "No pets";
          const n = Number(field("Total number of pets")?.[side]);
          const type = field("Pet type")?.[side];
          if (!n) return null;
          const noun = type === "Cats" ? "cat" : type === "Dogs" ? "dog" : "pet";
          return n + " " + noun + (n === 1 ? "" : "s");
        };
        if (pets("before") && pets("after")) return changeText(pets("before"),pets("after"));
      }
      const primary = rows.find(r => r.label === "Bedrooms") || (rows.length === 1 && rows[0]);
      if (primary) return changeText(primary.before,primary.after);
      return '<span class="plan-count">' + rows.length + ' updates</span>';
    }
    const items = [...groups.values()].map(group => {
      const {title,iconName,rows} = group;
      const single = rows.length === 1;
      const heading = single ? rows[0].heading : title;
      const line = icon(iconName) + '<span class="plan-label">' + esc(heading) + '</span>' + overview(group);
      if (single) return '<div class="plan-update">' + line + '</div>';
      return '<details><summary class="plan-update">' + line + icon("down") + '</summary><dl>' +
        rows.map(r => '<div><dt>' + esc(r.label) + '</dt><dd>' + changeText(r.before,r.after) + '</dd></div>').join("") +
        '</dl></details>';
    }).join("");
    return '<section class="plan-updates"><h2>Walkthrough updates</h2><div class="update-list">' + items + '</div></section>';
  }

  function figures(q) {
    return '<div class="plan-figures"><strong>' + money(q.total) + '</strong><span>' +
      icon("clock") + duration(q.minutes) + '</span></div>';
  }
  const online = plan => ["hold","reduce","same"].includes(plan);
  function options({comparison,plan}) {
    const {original,revised} = comparison;
    const card = (suggested, title, note, button) =>
      '<section class="plan-option' + (suggested ? ' recommended' : '') + '"><h2>' +
      icon(suggested ? "stars" : "calendar") + title + '</h2>' + figures(suggested ? revised : original) +
      '<p>' + note + '</p>' + button + '</section>';
    const recommended = online(plan) ?
      '<button class="primary" id="review-plan" aria-haspopup="dialog">Review &amp; approve' + icon("right") + '</button>' : contact;
    const message = online(plan) ? "Includes the updates from our walkthrough." :
      plan === "declined" ? "Your bank didn’t authorize the extra amount. Call us to change your plan." :
      "Please call us to arrange these changes.";
    return '<div class="plan-options">' + card(true,"Recommended plan",message,recommended) +
      card(false,"Original booking","Choose which areas we clean first.",
        '<button id="review-original" aria-haspopup="dialog">Keep original booking' + icon("right") + '</button>') +
      '</div><p class="plan-tax">Both totals include tax and applicable discounts.</p>';
  }

  function confirmation({comparison,plan},recommended,priorities) {
    const {original,revised,grease} = comparison;
    const change = revised.total - original.total;
    const terms = plan === "hold" ? 'Approving places a temporary hold of <strong>' + money(change) +
      '</strong> on your saved card. We’ll collect it when the visit is complete.' :
      plan === "reduce" ? 'Approving reduces your remaining balance by <strong>' + money(-change) + '</strong>.' :
      "Your payment amount stays the same.";
    const warning = '<div class="grease-note"><strong>Grease removal</strong><p>Grease removal may reveal discoloration or affect the color, sheen or finish of painted, aged or delicate surfaces. Complete removal without affecting these finishes cannot be guaranteed.</p>' +
      '<label><input id="grease" type="checkbox">I understand the risks of grease removal.</label></div>';
    return '<div class="between"><h2 id="question" tabindex="-1">' + (recommended ? "Approve the recommended plan?" : "Keep your original booking?") +
      '</h2><button id="dismiss" aria-label="Close">' + icon("close") + '</button></div>' +
      figures(recommended ? revised : original) +
      (recommended ? '<div id="terms">' + icon("card") + '<p>' + terms + '</p></div>' + (grease ? warning : "") :
        '<p id="terms">Our team will focus on your priorities within the time you booked. Some tasks may remain unfinished.</p>' +
        '<label for="priorities">What should we clean first? <span>(optional)</span></label>' +
        '<textarea id="priorities" rows="3" maxlength="600" placeholder="For example, the kitchen and bathroom">' + esc(priorities) + '</textarea>') +
      '<p id="decision-error" role="alert" hidden></p>' +
      '<button class="primary" aria-describedby="terms" id="' + (recommended ? 'approve">Approve revised quote · ' + money(revised.total) :
        'keep">Confirm original booking') + '</button><button id="cancel">Back to plans</button>';
  }

  function page(record) {
    const {comparison, status, plan} = record;
    const {original, revised} = comparison;
    const pending = status === "pending", approved = status === "approved", checking = status === "processing";
    const change = revised.total - original.total;
    const payment = plan === "hold" ? " We placed a temporary hold of " + money(change) +
      " on your saved card. We’ll collect it when the visit is complete." :
      plan === "reduce" ? " We reduced your remaining balance by " + money(-change) + "." :
      plan === "same" ? " Your payment amount is unchanged." : "";
    const confirmation = record.acknowledgmentSmsSent
      ? (record.acknowledgmentSent ? " We sent your confirmation by text and email." : " We texted your confirmation.")
      : (record.acknowledgmentSent ? " We emailed your confirmation." : "");
    const [title,description] = {
      pending:["Your cleaning plan",difference(comparison)],
      processing:["Checking your payment","We’re checking the hold with your bank. Your original plan stays in place until approval is confirmed."],
      approved:["New plan approved","Your team will follow the recommended plan." + payment +
        confirmation + " Your final invoice will follow after the cleaning is complete."],
      kept:["Original booking confirmed","Your cleaning time and price are unchanged."],
      expired:["Review link expired","No changes were approved. Please call us if you need help with your booking."]
    }[status];
    const result = checking ? '<button class="primary" id="check">Check payment status</button>' :
      '<section class="plan-option result"><h2>' + icon(status === "expired" ? "calendar" : "check") +
      (approved ? "Approved plan" : "Original booking") + '</h2>' + figures(approved ? revised : original) +
      (record.priorities ? '<p class="plan-priorities"><b>Your priorities</b>' + esc(record.priorities) + '</p>' : "") + '</section>';
    return '<div class="plan-intro"><div class="eyebrow">' + esc(record.service) + '</div><h1 tabindex="-1">' + title +
      '</h1><p>' + description + '</p></div>' + (pending ? options(record) : result) + updates(comparison.changes);
  }
  return {page,confirmation,contact};
}
if (typeof module === "object") module.exports = createCustomerReview;
