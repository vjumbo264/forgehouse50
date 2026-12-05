// OTP incident Dec 5 regression tests: stable results, hashed codes, cooldown/hourly cap/expiry/attempts,
// idempotent double tap, provider failure => delivery_failed (never sent), email_log, quota guard, leader codes.
import assert from 'node:assert/strict';
import { createTestD1 } from './helpers_d1.mjs';
import { hashPassword } from '../functions/lib/auth.mjs';
import { onRequestPost as forgot } from '../functions/api/auth/forgot_password.mjs';
import { onRequestPost as reset } from '../functions/api/auth/reset_password.mjs';
import { onRequestGet as helpSearch, onRequestPost as helpIssue } from '../functions/api/admin/help_signin.mjs';
import { onRequestPost as signup } from '../functions/api/auth/signup.mjs';
import { sendEmail } from '../functions/lib/email.mjs';

console.log('=== OTP incident tests ===');
const db = createTestD1();
const pwHash = await hashPassword('OldPassword123!');
for (const [id, email] of [['u1', 'ada@example.com'], ['u2', 'bob@example.com'], ['u3', 'cy@example.com']]) {
  db.prepare(`INSERT INTO profiles (id, email, name, surname, password_hash, avatar_id, role, email_verified) VALUES (?, ?, 'N', 'S', ?, 'av_1', 'member', 1)`).bind(id, email, pwHash).run();
}
let nowMs = Date.parse('2026-12-05T10:00:00.000Z');
const env = { DB: db, BREVO_API_KEY: 'k', get NOW_MS() { return nowMs; } };
const sent = []; let mode = 'ok';
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  if (!String(url).includes('api.brevo.com')) return realFetch(url, opts);
  if (mode === 'down') return new Response(JSON.stringify({ code: 'unauthorized', message: 'Key not found for a@b.com' }), { status: 401 });
  if (mode === 'throw') throw new Error('boom');
  sent.push(JSON.parse(opts.body));
  return new Response(JSON.stringify({ messageId: `<m${sent.length}@x>` }), { status: 201 });
};
const req = (path, body, headers = {}) => new Request('https://x.test' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const code = () => /letter-spacing:10px[^>]*>(\d{6})</.exec(sent[sent.length - 1].htmlContent)[1];
const ask = async (email) => { const r = await forgot({ request: req('/api/auth/forgot_password', { email }), env }); return { status: r.status, body: await r.json() }; };

// sent / unknown email (no enumeration, nothing sent)
let r = await ask('ada@example.com');
assert.equal(r.status, 200); assert.equal(r.body.result, 'sent'); assert.equal(sent.length, 1);
r = await ask('ghost@example.com');
assert.equal(r.status, 200); assert.equal(r.body.result, 'sent'); assert.equal(sent.length, 1);

// hashed at rest; log has no code and no full address
const row = await db.prepare("SELECT code, expires_at FROM otp_codes WHERE user_id='u1'").first();
assert.ok(row.code.startsWith('sha256:') && !row.code.includes(code()));
assert.equal(Date.parse(row.expires_at) - nowMs, 15 * 60 * 1000);
const logs = (await db.prepare('SELECT * FROM email_log').all()).results;
assert.ok(logs.some((l) => l.status === 'sent' && l.message_id && l.addr_masked.startsWith('a***@')));
assert.ok(!JSON.stringify(logs).includes('ada@example.com') && !JSON.stringify(logs).includes(code()));
assert.ok(logs.some((l) => l.status === 'no_account'));

// cooldown 60 s
nowMs += 30 * 1000;
r = await ask('ada@example.com');
assert.equal(r.status, 429); assert.equal(r.body.result, 'cooldown'); assert.ok(r.body.retry_after >= 29 && r.body.retry_after <= 31);
assert.equal(sent.length, 1);

// concurrent double tap: exactly one email
const [a, b] = await Promise.all([ask('bob@example.com'), ask('bob@example.com')]);
assert.equal(sent.length, 2, 'only one email for two simultaneous taps');
assert.deepEqual([a.body.result, b.body.result].sort(), ['cooldown', 'sent']);

// resend after cooldown invalidates previous code
const first = code(); nowMs += 31 * 1000; // ada: 61s since first
r = await ask('ada@example.com'); assert.equal(r.status, 200);
const second = code();
const bad = await reset({ request: req('/api/auth/reset_password', { email: 'ada@example.com', code: first === second ? '000000' : first, new_password: 'NewPassword1!' }), env });
if (first !== second) assert.equal(bad.status, 400);

// wrong attempts: 5 allowed then locked even with the right code
for (let i = 0; i < 5; i++) {
  const w = await reset({ request: req('/api/auth/reset_password', { email: 'ada@example.com', code: second === '123456' ? '654321' : '123456', new_password: 'NewPassword1!' }), env });
  assert.equal(w.status, 400);
}
const locked = await reset({ request: req('/api/auth/reset_password', { email: 'ada@example.com', code: second, new_password: 'NewPassword1!' }), env });
assert.equal(locked.status, 400); assert.match((await locked.json()).error, /Too many attempts/);

// expiry at 15 min
nowMs += 61 * 1000; await ask('cy@example.com'); const cyCode = code();
nowMs += 14 * 60 * 1000;
const ok14 = await reset({ request: req('/api/auth/reset_password', { email: 'cy@example.com', code: '000000', new_password: 'NewPassword1!' }), env });
assert.equal(ok14.status, 400); assert.match((await ok14.json()).error, /Incorrect/); // still valid at 14 min
nowMs += 2 * 60 * 1000;
const exp = await reset({ request: req('/api/auth/reset_password', { email: 'cy@example.com', code: cyCode, new_password: 'NewPassword1!' }), env });
assert.match((await exp.json()).error, /expired/);

// hourly cap: 5 codes per hour per email
db.prepare("DELETE FROM email_log").run();
nowMs = Date.parse('2026-12-05T12:00:00.000Z');
for (let i = 0; i < 5; i++) { r = await ask('bob@example.com'); assert.equal(r.body.result, 'sent', `send ${i}`); nowMs += 61 * 1000; }
r = await ask('bob@example.com'); assert.equal(r.status, 429); assert.equal(r.body.result, 'cooldown');

// provider failure => delivery_failed, never sent; no orphan code; logged with provider code
nowMs = Date.parse('2026-12-05T15:00:00.000Z'); mode = 'down';
r = await ask('cy@example.com');
assert.equal(r.status, 424); assert.equal(r.body.result, 'delivery_failed'); assert.notEqual(r.body.ok, true);
assert.match(r.body.error, /could not send the code/i); assert.ok(!r.body.error.includes('a@b.com'));
assert.equal(await db.prepare("SELECT id FROM otp_codes WHERE user_id='u3'").first(), null);
const fl = await db.prepare("SELECT * FROM email_log WHERE status='failed' ORDER BY created_at DESC").first();
assert.equal(fl.provider_status, 401); assert.equal(fl.error_code, 'unauthorized');
mode = 'throw'; r = await ask('cy@example.com'); assert.equal(r.body.result, 'delivery_failed');
mode = 'ok';

// quota guard: at 80 % only password reset is sent; other emails paused; warning logged once
db.prepare("DELETE FROM email_log").run();
const small = { ...env, EMAIL_DAILY_LIMIT: 10 };
nowMs = Date.parse('2026-12-06T09:00:00.000Z');
for (let i = 0; i < 8; i++) db.prepare("INSERT INTO email_log (id, created_at, kind, status) VALUES (?, ?, 'verify_email', 'sent')").bind('s' + i, new Date(nowMs).toISOString()).run();
const paused = await sendEmail(small, { to: 'new@example.com', subject: 's', html: 'h', kind: 'verify_email' });
assert.equal(paused.ok, false); assert.equal(paused.code, 'quota_reserved');
const essential = await sendEmail(small, { to: 'ada@example.com', subject: 's', html: 'h', kind: 'password_reset' });
assert.equal(essential.ok, true);
assert.equal((await db.prepare("SELECT COUNT(*) n FROM email_log WHERE status='warn_80'").first()).n, 1);
const su = await signup({ request: req('/api/auth/signup', { email: 'newbie@example.com', password: 'Password123!', name: 'New', surname: 'Bie', avatar_id: 'av_1' }), env: small });
assert.equal((await su.json()).email_sent, false);

// leader one-time code
const adminTok = 'a'.repeat(64);
db.prepare("INSERT INTO admin_credentials (id, username, password_hash, salt) VALUES ('adm1', 'leader', 'x', 'x')").run();
db.prepare("INSERT INTO admin_sessions (id, admin_id, expires_at, created_at, last_seen_at) VALUES (?, 'adm1', ?, ?, ?)").bind(adminTok, new Date(nowMs + 3600e3).toISOString(), new Date(nowMs).toISOString(), new Date(nowMs).toISOString()).run();
const memTok = 'b'.repeat(64);
db.prepare("INSERT INTO sessions (id, user_id, expires_at) VALUES (?, 'u2', ?)").bind(memTok, new Date(nowMs + 3600e3).toISOString()).run();
const auth = (t) => ({ Cookie: `fh50_session=${t}` });
const denied = await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u1' }, auth(memTok)), env });
assert.ok([401, 403].includes(denied.status), 'member cannot issue');
const none = await helpSearch({ request: new Request('https://x.test/api/admin/help_signin?q=ada'), env });
assert.equal(none.status, 401);
const found = await (await helpSearch({ request: new Request('https://x.test/api/admin/help_signin?q=ada', { headers: auth(adminTok) }), env })).json();
assert.equal(found.members[0].id, 'u1');
const issued = await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u1' }, auth(adminTok)), env });
assert.equal(issued.status, 200);
const ib = await issued.json(); assert.match(ib.code, /^\d{6}$/);
assert.ok(!('password' in ib) && !JSON.stringify(ib).includes('pbkdf2'));
const stored = await db.prepare("SELECT code, expires_at FROM otp_codes WHERE user_id='u1'").first();
assert.ok(stored.code.startsWith('sha256:'));
assert.equal(Date.parse(stored.expires_at) - nowMs, 15 * 60 * 1000);
const audit = await db.prepare('SELECT * FROM reset_code_audit').first();
assert.equal(audit.issued_by, 'adm1'); assert.equal(audit.target_user_id, 'u1');
assert.ok(!JSON.stringify(await db.prepare('SELECT * FROM admin_audit').all()).includes(ib.code));
// member uses it through the normal reset step; single use; then login works
const use = await reset({ request: req('/api/auth/reset_password', { email: 'ada@example.com', code: ib.code, new_password: 'FreshPassword1!' }), env });
assert.equal(use.status, 200);
const again = await reset({ request: req('/api/auth/reset_password', { email: 'ada@example.com', code: ib.code, new_password: 'Another1Pass!' }), env });
assert.equal(again.status, 400);
// attempts + expiry for leader codes
const i2 = await (await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u2' }, auth(adminTok)), env })).json();
for (let i = 0; i < 5; i++) await reset({ request: req('/api/auth/reset_password', { email: 'bob@example.com', code: i2.code === '111111' ? '222222' : '111111', new_password: 'FreshPassword1!' }), env });
assert.equal((await reset({ request: req('/api/auth/reset_password', { email: 'bob@example.com', code: i2.code, new_password: 'FreshPassword1!' }), env })).status, 400);
const i3 = await (await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u3' }, auth(adminTok)), env })).json();
nowMs += 16 * 60 * 1000;
assert.match((await (await reset({ request: req('/api/auth/reset_password', { email: 'cy@example.com', code: i3.code, new_password: 'FreshPassword1!' }), env })).json()).error, /expired/);
// per-leader rate limit
nowMs += 1000;
db.prepare("DELETE FROM reset_code_audit").run();
for (let i = 0; i < 10; i++) assert.equal((await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u1' }, auth(adminTok)), env })).status, 200);
assert.equal((await helpIssue({ request: req('/api/admin/help_signin', { user_id: 'u1' }, auth(adminTok)), env })).status, 429);

globalThis.fetch = realFetch;
console.log('PASSED all otp_incident_test checks!');
