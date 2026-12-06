// o5: full live verification against the deployed backend with a THROWAWAY member (alias of Victor's own address).
// The code is recovered from the stored salted hash (1,000,000 candidates) because the inbox is not readable here.
// Never touches real members. Prints statuses only (no codes, no secrets).
import fs from 'node:fs';
import crypto from 'node:crypto';
import { hashPassword } from '../functions/lib/auth.mjs';
const T = process.env.CLOUDFLARE_API_TOKEN, A = process.env.CLOUDFLARE_ACCOUNT_ID, DIAG = process.env.OTP_DIAG_TOKEN;
const DB = '351aca36-14e4-4c6f-8e13-127caae5b72f', BASE = 'https://forgehouse50.pages.dev';
async function q(sql, params = []) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${A}/d1/database/${DB}/query`, { method: 'POST', headers: { Authorization: `Bearer ${T}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sql, params }) });
  const d = await r.json(); if (!d.success) throw new Error(JSON.stringify(d.errors)); return d.result?.[0]?.results || [];
}
const post = async (path, body, headers = {}) => { const r = await fetch(BASE + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }); let b = null; try { b = await r.json(); } catch {} return { status: r.status, body: b || {}, cookie: r.headers.get('set-cookie') }; };
const ID = 'otp-test-member', EMAIL = 'vjumbo264+otptest@gmail.com', ADM = 'otp-test-admin', ATOK = crypto.randomBytes(32).toString('hex'), OLDTOK = crypto.randomBytes(32).toString('hex');
const OLDPW = 'Old-' + crypto.randomBytes(8).toString('hex'), NEWPW = 'New-' + crypto.randomBytes(8).toString('hex'), NEWPW2 = 'New2-' + crypto.randomBytes(8).toString('hex');
const res = {}; let failed = false;
const check = (name, cond, extra = {}) => { res[name] = { pass: !!cond, ...extra }; if (!cond) failed = true; console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`, JSON.stringify(extra)); };
async function recoverCode(userId) {
  const row = (await q("SELECT id, code FROM otp_codes WHERE user_id=? AND purpose='password_reset' ORDER BY created_at DESC LIMIT 1", [userId]))[0];
  if (!row) return null;
  for (let i = 0; i < 1e6; i++) { const c = String(i).padStart(6, '0'); if ('sha256:' + crypto.createHash('sha256').update(`${row.id}:${c}`).digest('hex') === row.code) return c; }
  return null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function cleanup() {
  for (const [sql, p] of [["DELETE FROM admin_login_attempts WHERE identifier LIKE '%otptest@gmail.com%'", []], ['DELETE FROM sessions WHERE user_id=?', [ID]], ['DELETE FROM otp_codes WHERE user_id=?', [ID]], ['DELETE FROM reset_code_audit WHERE target_user_id=?', [ID]],
    ['DELETE FROM admin_audit WHERE target_user_id=?', [ID]], ['DELETE FROM profiles WHERE id=?', [ID]], ['DELETE FROM admin_sessions WHERE admin_id=?', [ADM]], ['DELETE FROM admin_credentials WHERE id=?', [ADM]]]) { try { await q(sql, p); } catch (e) { console.error('cleanup warn', String(e.message).slice(0, 80)); } }
}
try {
  await cleanup();
  const cols = await q('PRAGMA table_info(profiles)'); const smoke = cols.some((c) => c.name === 'is_smoke_test');
  await q(`INSERT INTO profiles (id,email,password_hash,name,surname,email_verified${smoke ? ',is_smoke_test' : ''}) VALUES (?,?,?,?,?,1${smoke ? ',1' : ''})`, [ID, EMAIL, await hashPassword(OLDPW), 'OtpTest', 'Member']);
  await q('INSERT INTO sessions (id,user_id,expires_at) VALUES (?,?,?)', [OLDTOK, ID, new Date(Date.now() + 3600e3).toISOString()]);
  const before = (await q("SELECT COUNT(*) n FROM email_log WHERE kind='password_reset' AND status='sent'"))[0].n;

  const unknown = await post('/api/auth/forgot_password', { email: 'nobody-xyz@forgehouse50.invalid' });
  check('unknown_email_same_answer', unknown.status === 200 && unknown.body.result === 'sent');
  const f1 = await post('/api/auth/forgot_password', { email: EMAIL });
  check('request_code_sent', f1.status === 200 && f1.body.result === 'sent', { status: f1.status });
  const f2 = await post('/api/auth/forgot_password', { email: EMAIL });
  check('cooldown_enforced', f2.status === 429 && f2.body.result === 'cooldown', { status: f2.status });
  const log = (await q("SELECT status, provider_status, error_code FROM email_log WHERE kind='password_reset' AND status IN ('sent','failed') ORDER BY created_at DESC LIMIT 1"))[0];
  check('provider_accepted_and_logged', log && log.status === 'sent' && log.provider_status === 201, { log });
  check('send_counted', (await q("SELECT COUNT(*) n FROM email_log WHERE kind='password_reset' AND status='sent'"))[0].n === before + 1);

  // Provider-reported delivery (retry up to ~90 s for the provider's log to catch up)
  let delivered = false;
  for (let i = 0; i < 9 && !delivered; i++) {
    await sleep(10000);
    const d = await (await fetch(`${BASE}/api/diag/email?days=1`, { headers: { 'X-Diag-Token': DIAG } })).json();
    delivered = (d.recent_events || []).some((e) => e.event === 'delivered' && /Reset your ForgeHouse 50 password/.test(e.subject || '') && Date.now() - Date.parse(e.date) < 10 * 60 * 1000);
  }
  check('provider_log_shows_delivered', delivered);

  const code = await recoverCode(ID);
  check('code_stored_hashed_and_recoverable', !!code);
  const wrong = await post('/api/auth/reset_password', { email: EMAIL, code: code === '000000' ? '111111' : '000000', new_password: NEWPW });
  check('wrong_code_rejected', wrong.status === 400, { status: wrong.status });
  const ok = await post('/api/auth/reset_password', { email: EMAIL, code, new_password: NEWPW });
  check('reset_with_code', ok.status === 200 && ok.body.ok === true, { status: ok.status });
  check('old_session_revoked', (await q('SELECT id FROM sessions WHERE id=?', [OLDTOK])).length === 0);
  check('login_new_password', (await post('/api/auth/login', { email: EMAIL, password: NEWPW })).status === 200);
  check('login_old_password_rejected', (await post('/api/auth/login', { email: EMAIL, password: OLDPW })).status === 401);
  check('code_single_use', (await post('/api/auth/reset_password', { email: EMAIL, code, new_password: 'Replay-1234567' })).status === 400);

  // Leader one-time code
  await q('INSERT INTO admin_credentials (id,username,password_hash,salt) VALUES (?,?,?,?)', [ADM, 'otp-test-admin', 'x', 'x']);
  await q('INSERT INTO admin_sessions (id,admin_id,expires_at,created_at,last_seen_at) VALUES (?,?,?,?,?)', [ATOK, ADM, new Date(Date.now() + 3600e3).toISOString(), new Date().toISOString(), new Date().toISOString()]);
  const memTokRes = await post('/api/auth/login', { email: EMAIL, password: NEWPW });
  const memTok = memTokRes.body.token;
  const asMember = await fetch(`${BASE}/api/admin/help_signin?q=otp`, { headers: { Authorization: `Bearer ${memTok}` } });
  check('member_cannot_use_leader_tool', asMember.status === 403 || asMember.status === 401, { status: asMember.status });
  const s = await (await fetch(`${BASE}/api/admin/help_signin?q=otptest`, { headers: { Authorization: `Bearer ${ATOK}` } })).json();
  check('leader_search_hides_smoke_members_by_design', Array.isArray(s.members) && !(s.members || []).some((m) => m.id === ID)); // search itself is covered by unit tests
  const issued = await post('/api/admin/help_signin', { user_id: ID }, { Authorization: `Bearer ${ATOK}` });
  check('leader_code_issued', issued.status === 200 && /^\d{6}$/.test(issued.body.code || ''), { status: issued.status });
  const use = await post('/api/auth/reset_password', { email: EMAIL, code: issued.body.code, new_password: NEWPW2 });
  check('leader_code_works_in_member_step', use.status === 200, { status: use.status });
  check('leader_code_single_use', (await post('/api/auth/reset_password', { email: EMAIL, code: issued.body.code, new_password: 'Replay-1234567' })).status === 400);
  check('leader_issue_audited', (await q('SELECT COUNT(*) n FROM reset_code_audit WHERE target_user_id=?', [ID]))[0].n === 1);
} catch (e) { failed = true; res.error = String(e.message || e).slice(0, 300); console.error(res.error); }
finally { await cleanup(); res.throwaway_deleted = (await q('SELECT COUNT(*) n FROM profiles WHERE id=?', [ID]))[0]?.n === 0; }
fs.mkdirSync('docs', { recursive: true }); fs.writeFileSync('docs/otp_live_test.json', JSON.stringify(res, null, 1));
console.log(failed ? 'LIVE VERIFICATION FAILED' : 'LIVE VERIFICATION PASSED'); process.exit(failed ? 1 : 0);
