// POST /api/install_report: anonymous app-install failure details from the Android updater (m2).
// No authentication (a fresh install has no session). Stores only device model, Android version,
// ABIs, version codes, status code and the system message. Size-capped and bounded in total rows.
import { json, badRequest, readJson, uuid } from '../lib/http.mjs';

const MAX_ROWS = 2000;
const clip = (v, n) => (v == null ? null : String(v).replace(/[\u0000-\u001f]/g, ' ').slice(0, n));
const int = v => (Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : null);

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body || typeof body !== 'object') return badRequest('Invalid report');
  const reason = clip(body.reason, 40);
  if (!reason || !/^[a-z_]+$/.test(reason)) return badRequest('reason is required');
  await env.DB.prepare(
    `INSERT INTO install_reports (id, reason, status_code, system_message, device_model, android_version, abis, installed_version_code, offered_version_code)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(uuid(), reason, int(body.status_code), clip(body.system_message, 300), clip(body.device_model, 80),
    clip(body.android_version, 20), clip(body.abis, 80), int(body.installed_version_code), int(body.offered_version_code)).run();
  // keep the table bounded
  await env.DB.prepare(
    `DELETE FROM install_reports WHERE id NOT IN (SELECT id FROM install_reports ORDER BY created_at DESC LIMIT ${MAX_ROWS})`
  ).run();
  return json({ ok: true });
}
