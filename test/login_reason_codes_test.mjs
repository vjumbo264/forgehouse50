import assert from 'node:assert/strict';
import { createTestD1 } from './helpers_d1.mjs';
import { onRequestPost as memberLogin } from '../functions/api/auth/login.mjs';
import { onRequestPost as adminLogin } from '../functions/api/admin/login.mjs';
import { onRequestGet as getMe } from '../functions/api/auth/me.mjs';
import { hashPassword } from '../functions/lib/auth.mjs';

console.log('=== m3: distinct stable reason codes; wrong password is never token_expired ===');
const DB = createTestD1();
const env = { DB };
const hash = await hashPassword('correct-horse');
DB.exec(`INSERT INTO profiles (id,email,name,surname,password_hash,role,email_verified) VALUES ('u1','m@x.org','Mo','X','${hash}','member',1);`);
const post = (url, body) => new Request(`https://x.pages.dev${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// wrong password + unknown email: identical 401 invalid_credentials, no token reasons
for (const email of ['m@x.org', 'nobody@x.org']) {
  const r = await memberLogin({ request: post('/api/auth/login', { email, password: 'nope' }), env });
  const j = await r.json();
  assert.equal(r.status, 401); assert.equal(j.reason, 'invalid_credentials');
  assert.ok(!/session/i.test(j.error), 'wrong password must never say session expired');
}
// admin wrong password
const ra = await adminLogin({ request: post('/api/admin/login', { username: 'ghost', password: 'x' }), env });
const ja = await ra.json();
assert.equal(ra.status, 401); assert.equal(ja.reason, 'invalid_credentials'); assert.ok(!/session/i.test(ja.error));

// expired / revoked / missing session -> token_* reasons with 401
const exp = new Date(Date.now() - 1000).toISOString();
DB.exec(`INSERT INTO sessions (id,user_id,expires_at) VALUES ('${'e'.repeat(64)}','u1','${exp}')`);
const me = tok => getMe({ request: new Request('https://x.pages.dev/api/auth/me', { headers: tok ? { Authorization: `Bearer ${tok}` } : {} }), env });
let r = await me('e'.repeat(64)); assert.equal(r.status, 401); assert.equal((await r.json()).reason, 'token_expired');
r = await me('f'.repeat(64)); assert.equal(r.status, 401); assert.equal((await r.json()).reason, 'token_revoked');

// rate limit: after repeated failures member login answers 429 rate_limited
let last;
for (let i = 0; i < 6; i++) last = await memberLogin({ request: post('/api/auth/login', { email: 'rl@x.org', password: 'bad' }), env });
assert.equal(last.status, 429); assert.equal((await last.json()).reason, 'rate_limited');
// correct login still works for another account and never returns a token reason
const ok = await memberLogin({ request: post('/api/auth/login', { email: 'm@x.org', password: 'correct-horse' }), env });
assert.equal(ok.status, 200);
console.log('PASS login_reason_codes_test');
