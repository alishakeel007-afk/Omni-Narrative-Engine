const assert = require('node:assert/strict');
const { loadTs } = require('../scripts/test-studio.cjs');
const { rejectsCrossOriginMutation } = loadTs('lib/studio/request-origin.ts');
const headers = site => new Headers(site ? { 'sec-fetch-site': site } : {});
for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
  assert.equal(rejectsCrossOriginMutation(method, headers('cross-site')), true);
  assert.equal(rejectsCrossOriginMutation(method, headers('same-site')), true);
  assert.equal(rejectsCrossOriginMutation(method, headers('same-origin')), false);
  assert.equal(rejectsCrossOriginMutation(method, headers()), false);
}
assert.equal(rejectsCrossOriginMutation('GET', headers('cross-site')), false);
console.log('PASS: browser cross-origin studio mutations blocked; same-origin and existing clients remain supported.');
