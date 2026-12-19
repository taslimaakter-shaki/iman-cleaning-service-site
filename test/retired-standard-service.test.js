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
  const content = read(file);
  assert.doesNotMatch(content, /standard-cleaning\.html/i, file);
  if (file === 'agreement.html') {
    // The agreement covers separately quoted work and compares service scope.
    // It must not offer standalone Standard Cleaning as an instant booking.
    assert.match(content, /offers standard cleaning, [^.]+ as separately quoted\./);
    const instantServices = content.match(/residential Instant Pricing customers select [^.]+\./)?.[0];
    assert(instantServices);
    assert.doesNotMatch(instantServices, /standard cleaning/i);
    assert.doesNotMatch(content, /service=standard\b|<a\b[^>]*>[^<]*standard cleaning/i);
    const mentions = [...content.matchAll(/<section id="section-(\d+)">([\s\S]*?)<\/section>/g)]
      .filter(([, , body]) => /\bstandard cleaning\b/i.test(body));
    assert.deepEqual(mentions.map(([, section]) => section), ['1', '10', '28']);
  } else {
    assert.doesNotMatch(content, /\bstandard cleaning\b/i, file);
  }
}
assert.equal((read('book-now.html').match(/data-booking-service="recurring"/g) || []).length, 1);
assert.doesNotMatch(read('book-now.html'), /data-booking-service="standard"/);
assert.ok(!catalogForClient().some(pkg => pkg.serviceKey === 'standard'));
for (const request of [{ packageIds: ['standard__studio_1bath'] }, { pricingMode: 'standard_formula' },
  { packageSnapshot: { serviceKey: 'standard' } }, { eligibility: { requestedService: 'standard' } }]) {
  assert.throws(() => assertBookableService(request), { statusCode: 410 });
}
assert.doesNotThrow(() => assertBookableService({ serviceKey: 'recurring', previousOrderNumber: '12345678' }));
