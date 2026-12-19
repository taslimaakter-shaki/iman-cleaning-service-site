const assert = require('node:assert/strict');
const fs = require('node:fs');
const { assertBookableService } = require('../api/booking/_service-policy');
const { catalogForClient } = require('../api/booking/_shared');
const read = file => fs.readFileSync(file, 'utf8');

assert.ok(!fs.existsSync('standard-cleaning.html'));
for (const url of ['/standard-cleaning.html', '/standard-cleaning']) {
  assert.ok(JSON.parse(read('vercel.json')).redirects.some(rule => rule.source === url &&
    rule.destination === '/recurring-cleaning.html' && rule.permanent));
}
for (const file of fs.readdirSync('.').filter(name => name.endsWith('.html')).concat('sitemap.xml','data.js','_partials.js','assets/homepage-sections.min.js')) {
  assert.doesNotMatch(read(file), /standard-cleaning\.html|\bstandard cleaning\b/i, file);
}
assert.equal((read('book-now.html').match(/data-booking-service="recurring"/g) || []).length, 1);
assert.doesNotMatch(read('book-now.html'), /data-booking-service="standard"/);
assert.ok(!catalogForClient().some(pkg => pkg.serviceKey === 'standard'));
for (const request of [{ packageIds: ['standard__studio_1bath'] }, { pricingMode: 'standard_formula' },
  { packageSnapshot: { serviceKey: 'standard' } }, { eligibility: { requestedService: 'standard' } }]) {
  assert.throws(() => assertBookableService(request), { statusCode: 410 });
}
assert.doesNotThrow(() => assertBookableService({ serviceKey: 'recurring', previousOrderNumber: '12345678' }));
