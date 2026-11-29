// fix_round_nov29 / m1: points repair runner for GitHub Actions.
// Talks to D1 through the Cloudflare REST API (token comes from Actions secrets, never printed).
// MODE=dry (default) only reports. MODE=apply credits missing reading awards idempotently
// (same idempotency keys as the normal flow, so a second run changes nothing) and writes audit rows.
// Writes docs/POINTS_REPAIR.md (internal id + first name only, no secrets).
import fs from 'node:fs';
import { findMissingReadingAwards, reconcileReadingPoints, totalPoints, REPAIR_REASON } from '../functions/lib/points.mjs';

const { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACC } = process.env;
const DB_ID = '351aca36-14e4-4c6f-8e13-127caae5b72f';
const MODE = (process.env.MODE || 'dry').toLowerCase();
if (!TOKEN || !ACC) { console.error('Missing Cloudflare env'); process.exit(1); }

async function q(sql, params) {
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACC}/d1/database/${DB_ID}/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, params }),
  });
  const j = await r.json();
  if (!j.success) throw new Error('D1 error: ' + JSON.stringify(j.errors).slice(0, 300));
  return j.result[0];
}
function stmt(sql, bound = []) {
  return {
    bind: (...a) => stmt(sql, a.map(v => (v === undefined ? null : v))),
    first: async (col) => { const r = (await q(sql, bound)).results?.[0] ?? null; return r && col ? r[col] : r; },
    all: async () => { const r = await q(sql, bound); return { results: r.results || [], success: true, meta: r.meta || {} }; },
    run: async () => { const r = await q(sql, bound); return { success: true, meta: r.meta || {} }; },
  };
}
const db = { prepare: (sql) => stmt(sql) };

const { results: members } = await db.prepare(
  `SELECT id, name FROM profiles WHERE role != 'admin' AND COALESCE(is_smoke_test,0)=0 AND email_verified=1 ORDER BY created_at`
).all();

const rows = []; let credited = 0; let would = 0;
for (const p of members) {
  const missing = await findMissingReadingAwards(db, p.id);
  if (!missing.length) continue;
  const before = await totalPoints(db, p.id);
  let got = 0;
  if (MODE === 'apply') {
    const r = await reconcileReadingPoints(db, p.id, { reason: REPAIR_REASON });
    got = r.credited;
    for (const m of r.applied) {
      await db.prepare(
        `INSERT INTO admin_audit (id, admin_id, action, target_user_id, target_display_name, day_number, points_reversed)
         VALUES (?, 'system:points_repair_nov29', ?, ?, ?, ?, 0)`
      ).bind(crypto.randomUUID(), `points_repair:${m.action}:+${m.points}`, p.id, (p.name || '').split(' ')[0] || null, m.day_number).run();
    }
  }
  const after = MODE === 'apply' ? await totalPoints(db, p.id) : before;
  const w = missing.reduce((s, m) => s + m.points, 0);
  would += w; credited += got;
  rows.push({ id: p.id, first: (p.name || '').split(' ')[0] || '-', missing, w, got, before, after });
}

let md = `# Points repair report (fix_round_nov29 / m1)\n\n`;
md += `- Mode: **${MODE === 'apply' ? 'APPLIED' : 'DRY RUN (nothing changed)'}**\n- Run at: ${new Date().toISOString()}\n- Reason on ledger rows: "${REPAIR_REASON}"\n`;
md += `- Members scanned: ${members.length}\n- Members affected: ${rows.length}\n- Points ${MODE === 'apply' ? 'credited' : 'that would be credited'}: ${MODE === 'apply' ? credited : would}\n\n`;
md += `Only genuinely completed days (final chapter reached) with a missing \`reading_completed\` / \`daily_streak\` / \`programme_completed\` ledger row are listed. Quiz points, catch-up streak rules, admin-marked days, admin and smoke-test accounts are never touched. Idempotent: running again changes nothing.\n\n`;
md += `| Member (id, first name) | Missing awards | ${MODE === 'apply' ? 'Credited' : 'Would credit'} | Total before | Total after |\n|---|---|---|---|---|\n`;
for (const r of rows) {
  md += `| ${r.id.slice(0, 8)}… ${r.first} | ${r.missing.map(m => `${m.action}${m.day_number ? ' d' + m.day_number : ''} (+${m.points})`).join(', ')} | ${MODE === 'apply' ? r.got : r.w} | ${r.before} | ${r.after} |\n`;
}
fs.mkdirSync('docs', { recursive: true });
fs.writeFileSync(MODE === 'apply' ? 'docs/POINTS_REPAIR.md' : 'docs/POINTS_REPAIR.md', md);
console.log(`${MODE}: scanned=${members.length} affected=${rows.length} ${MODE === 'apply' ? 'credited' : 'would_credit'}=${MODE === 'apply' ? credited : would}`);
