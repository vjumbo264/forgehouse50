// POST /api/admin/points_repair  { dry_run?: boolean (default true), user_id?: string }
// fix_round_nov29 / m1. Finds members whose reading-completion points are missing
// from the ledger for days genuinely recorded complete, and (only when
// dry_run === false) credits them idempotently with an audit trail.
// - Never touches quiz points, streak rules, catch-up rules or admin/test accounts.
// - Same idempotency keys as the normal flow, so a second run changes nothing.
// - Members are reported by internal id and first name only.
import { json, forbidden, readJson, uuid } from '../../lib/http.mjs';
import { requireUser, requireAdmin } from '../../lib/auth.mjs';
import { findMissingReadingAwards, reconcileReadingPoints, totalPoints, REPAIR_REASON } from '../../lib/points.mjs';

export async function onRequestPost({ request, env }) {
  const { user, response } = await requireUser(request, env);
  if (response) return response;
  if (!requireAdmin(user)) return forbidden('Admin access required');

  const body = (await readJson(request)) || {};
  const dryRun = body.dry_run !== false; // default: dry run
  const only = body.user_id ? String(body.user_id) : null;

  const { results } = await env.DB.prepare(
    `SELECT id, name FROM profiles
      WHERE role != 'admin' AND COALESCE(is_smoke_test, 0) = 0 AND email_verified = 1
        ${only ? 'AND id = ?' : ''}
      ORDER BY created_at`
  ).bind(...(only ? [only] : [])).all();

  const members = [];
  let totalCredited = 0;
  for (const p of results || []) {
    const missing = await findMissingReadingAwards(env.DB, p.id);
    if (missing.length === 0) continue;
    const before = await totalPoints(env.DB, p.id);
    let credited = 0;
    if (!dryRun) {
      const r = await reconcileReadingPoints(env.DB, p.id, { reason: REPAIR_REASON });
      credited = r.credited;
      for (const m of r.applied) {
        await env.DB.prepare(
          `INSERT INTO admin_audit (id, admin_id, action, target_user_id, target_display_name, day_number, points_reversed)
           VALUES (?, ?, ?, ?, ?, ?, 0)`
        ).bind(uuid(), user.id, `points_repair:${m.action}:+${m.points}`, p.id, p.name || null, m.day_number).run();
      }
    }
    const after = dryRun ? before : await totalPoints(env.DB, p.id);
    totalCredited += credited;
    members.push({
      user_id: p.id,
      first_name: p.name || null,
      missing: missing.map(m => ({ day_number: m.day_number, action: m.action, points: m.points })),
      would_credit: missing.reduce((s, m) => s + m.points, 0),
      credited,
      total_before: before,
      total_after: after,
    });
  }
  return json({ ok: true, dry_run: dryRun, members_affected: members.length, total_credited: totalCredited, members });
}
