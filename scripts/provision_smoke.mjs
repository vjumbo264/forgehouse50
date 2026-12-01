// Creates (or removes with --cleanup) a hidden smoke member through the D1 REST API (GitHub Actions secrets only).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { hashPassword } from '../functions/lib/auth.mjs';
const CF_TOKEN = process.env.CLOUDFLARE_API_TOKEN, CF_ACCOUNT_ID = process.env.CLOUDFLARE_ACCOUNT_ID;
const CF_DB_ID = process.env.CLOUDFLARE_D1_ID || '351aca36-14e4-4c6f-8e13-127caae5b72f';
const ID = 'smoke-crash-member', EMAIL = 'smoke-crash@forgehouse50.invalid';
async function q(sql, params = []) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/d1/database/${CF_DB_ID}/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${CF_TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ sql, params }) });
  const d = await r.json(); if (!r.ok || !d.success) throw new Error('D1 ' + JSON.stringify(d.errors || d)); return d.result?.[0]?.results || [];
}
for (const t of ['sessions', 'reading_progress', 'points']) await q(`DELETE FROM ${t} WHERE user_id = ?`, [ID]).catch(() => {});
await q('DELETE FROM profiles WHERE id = ? OR email = ?', [ID, EMAIL]);
if (process.argv.includes('--cleanup')) { console.log('smoke member removed'); process.exit(0); }
const pass = crypto.randomBytes(12).toString('hex');
await q(`INSERT INTO profiles (id,email,password_hash,name,surname,role,email_verified,programme_start_date,is_smoke_test) VALUES (?,?,?,?,?,'member',1,'2026-11-24',1)`,
  [ID, EMAIL, await hashPassword(pass), 'Smoke', 'Crash']);
console.log(`::add-mask::${pass}`);
fs.appendFileSync(process.env.GITHUB_ENV, `SMOKE_EMAIL=${EMAIL}\nSMOKE_PASS=${pass}\n`);
console.log('smoke member created');
