// GET    /api/admin/install_reports  -> counts per reason + latest reports
// DELETE /api/admin/install_reports  -> clear all reports
import { json, forbidden } from '../../lib/http.mjs';
import { requireUser, requireAdmin } from '../../lib/auth.mjs';

async function guard(request, env) {
  const { user, response } = await requireUser(request, env);
  if (response) return { response };
  if (!requireAdmin(user)) return { response: forbidden('Admin access required') };
  return {};
}

export async function onRequestGet({ request, env }) {
  const g = await guard(request, env); if (g.response) return g.response;
  const counts = await env.DB.prepare('SELECT reason, COUNT(*) AS n FROM install_reports GROUP BY reason ORDER BY n DESC').all();
  const latest = await env.DB.prepare(
    `SELECT reason, status_code, system_message, device_model, android_version, abis, installed_version_code, offered_version_code, created_at
       FROM install_reports ORDER BY created_at DESC LIMIT 100`
  ).all();
  return json({ ok: true, counts: counts.results || [], latest: latest.results || [] });
}

export async function onRequestDelete({ request, env }) {
  const g = await guard(request, env); if (g.response) return g.response;
  await env.DB.prepare('DELETE FROM install_reports').run();
  return json({ ok: true, cleared: true });
}
