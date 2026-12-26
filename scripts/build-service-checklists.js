// Run node scripts/build-service-checklists.js after editing the included lists.
// Extract only explicitly included work, never prices, guarantees or exclusions.
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const text = html => html.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&nbsp;/g," ")
  .replace(/(?:&#39;|&rsquo;)/g,"’").replace(/\s+/g," ").trim();
const list = html => Array.from(html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi), m => text(m[1]));
function build() {
  const catalog = {};
  for (const [key, file] of Object.entries({
    deep:"deep-cleaning", move:"move-in-move-out-cleaning", recurring:"recurring-cleaning",
    post:"post-construction-cleaning", organization:"hourly-organization-service",
    airbnb:"airbnb-cleaning", office:"office-cleaning", restaurant:"restaurant-cleaning",
    retail:"retail-store-cleaning", medical:"medical-clinic-cleaning", janitorial:"janitorial-recurring-cleaning"
  })) {
    const html = fs.readFileSync(path.join(root, file + ".html"),"utf8");
    const sections = catalog[key] = {};
    for (const [,heading,body] of html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>([\s\S]*?)(?=<h2\b|<\/main>)/gi)) {
      const title = text(heading);
      const kind = {
        "What’s Included in the Kitchen":"kitchen", "What’s Included in the Bathroom":"bathroom",
        "What’s Included in Bedrooms & Living Areas":"living", "General Cleaning Includes":"general",
        "Kitchen Cleaning Includes":"kitchen", "Bathroom Cleaning Includes":"bathroom",
        "Bedrooms & Living Areas Include":"living", "What's Included":"general",
        "Closets & Bedrooms":"closets", "Kitchens & Bathrooms":"storage", "Living Areas & Home Offices":"office"
      }[title];
      if (!kind) continue;
      const groups = Array.from(body.matchAll(/<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/gi),
        m => ({title:text(m[1]),tasks:list(m[2])}));
      sections[kind] = groups.length ? groups : [{title:kind === "general" ? "General cleaning" : "Room cleaning",
        tasks:list(body.match(/<ul\b[^>]*>[\s\S]*?<\/ul>/i)?.[0] || "")}];
      if (sections[kind].some(g => !g.tasks.length || g.tasks.some(t => !t || t.includes("$")))) throw Error(file + " / " + title);
    }
    if (!Object.keys(sections).length) throw Error("Missing included work for " + file);
  }
  return catalog;
}
if (require.main === module) fs.writeFileSync(path.join(root,"api/crm/_service-tasks.json"),JSON.stringify(build(),null,2)+"\n");
module.exports = build;
