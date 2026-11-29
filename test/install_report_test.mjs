import assert from 'node:assert/strict';
import { createTestD1 } from './helpers_d1.mjs';
import { onRequestPost as report } from '../functions/api/install_report.mjs';
import { onRequestGet as list, onRequestDelete as clear } from '../functions/api/admin/install_reports.mjs';

console.log('=== m2: install_report endpoint ===');
const DB = createTestD1(); const env = { DB };
const post = b => new Request('https://x.pages.dev/api/install_report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
let r = await report({ request: post({ reason: 'downgrade', status_code: 1, device_model: 'Tecno KG5', android_version: '13', abis: 'arm64-v8a', installed_version_code: 44, offered_version_code: 40 }), env });
assert.equal(r.status, 200);
await report({ request: post({ reason: 'downgrade', device_model: 'Infinix X', android_version: '14' }), env });
await report({ request: post({ reason: 'signature_mismatch', system_message: 'x'.repeat(1000) }), env });
r = await report({ request: post({ reason: 'BAD REASON!' }), env }); assert.equal(r.status, 400);
r = await report({ request: post({}), env }); assert.equal(r.status, 400);
const rows = (await DB.prepare('SELECT * FROM install_reports').all()).results;
assert.equal(rows.length, 3);
assert.ok(rows.every(x => !('email' in x) && !('user_id' in x)), 'no personal columns');
assert.ok(rows.find(x => x.reason === 'signature_mismatch').system_message.length <= 300, 'message clipped');

// non-admin / anonymous cannot list or clear
r = await list({ request: new Request('https://x.pages.dev/api/admin/install_reports'), env }); assert.equal(r.status, 401);
r = await clear({ request: new Request('https://x.pages.dev/api/admin/install_reports', { method: 'DELETE' }), env }); assert.equal(r.status, 401);
// admin session: counts per reason, then clear
const exp = new Date(Date.now() + 3600e3).toISOString();
DB.exec(`INSERT INTO admin_credentials (id,username,password_hash,salt) VALUES ('a1','boss','x','y');`);
DB.exec(`INSERT INTO admin_sessions (id,admin_id,expires_at) VALUES ('${'a'.repeat(64)}','a1','${exp}')`);
const H = { Authorization: 'Bearer ' + 'a'.repeat(64) };
r = await list({ request: new Request('https://x.pages.dev/api/admin/install_reports', { headers: H }), env });
assert.equal(r.status, 200);
const j = await r.json();
assert.equal(j.counts.find(c => c.reason === 'downgrade').n, 2);
assert.equal(j.latest.length, 3);
r = await clear({ request: new Request('https://x.pages.dev/api/admin/install_reports', { method: 'DELETE', headers: H }), env });
assert.equal((await r.json()).cleared, true);
assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM install_reports').first()).n, 0);
console.log('PASS install_report_test');
