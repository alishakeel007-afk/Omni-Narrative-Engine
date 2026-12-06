const assert = require('node:assert/strict');
const { studioChildEnv } = require('../scripts/studio-env.cjs');
const original = { SUPABASE_SERVICE_ROLE_KEY: 'your_supabase_service_role_key', OTHER: 'value' };
assert.equal(studioChildEnv(original).SUPABASE_SERVICE_ROLE_KEY, undefined);
assert.equal(original.SUPABASE_SERVICE_ROLE_KEY, 'your_supabase_service_role_key');
assert.equal(studioChildEnv({ SUPABASE_SERVICE_ROLE_KEY: 'valid-explicit-key' }).SUPABASE_SERVICE_ROLE_KEY, 'valid-explicit-key');
assert.equal(studioChildEnv(original).OTHER, 'value');
console.log('PASS: documented placeholder is removed only from child processes; explicit configuration is preserved.');
