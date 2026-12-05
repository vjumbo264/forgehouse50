// GET /api/diag/email — read-only Brevo account/deliverability diagnostics (OTP incident Dec 5).
// Gated: requires header X-Diag-Token whose SHA-256 equals DIAG_TOKEN_SHA256. The token is derived inside the
// GitHub Actions job from an existing Actions secret, so no new secret is stored and the key is never printed.
import { json, forbidden } from "../../lib/http.mjs";

const DIAG_TOKEN_SHA256 = "0d6be392ef4fb5127bdb1a393eb8b7152fb50f6110cc25420c6a3124dc956162";

async function sha256Hex(s) {
  const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
}
function mask(e) {
  const s = String(e || ""); const i = s.indexOf("@");
  return i < 1 ? "?" : `${s[0]}***${s.slice(i)}`.replace(/@(.)[^.]*/, "@$1***");
}
async function brevo(env, path) {
  const r = await fetch(`https://api.brevo.com/v3${path}`, { headers: { "api-key": env.BREVO_API_KEY, Accept: "application/json" } });
  let body = null; try { body = await r.json(); } catch {}
  return { status: r.status, body };
}

export async function onRequestGet({ request, env }) {
  const t = request.headers.get("X-Diag-Token") || "";
  if (!t || (await sha256Hex(t)) !== DIAG_TOKEN_SHA256) return forbidden();
  const out = { key_configured: !!env.BREVO_API_KEY };
  if (!env.BREVO_API_KEY) return json(out);
  const acc = await brevo(env, "/account");
  out.account_status = acc.status;
  if (acc.body) {
    out.plan = (acc.body.plan || []).map((p) => ({ type: p.type, creditsType: p.creditsType, credits: p.credits }));
    out.account_message = acc.body.message || acc.body.code || undefined;
  }
  const snd = await brevo(env, "/senders");
  out.senders_status = snd.status;
  out.senders = (snd.body?.senders || []).map((s) => ({ email: mask(s.email), active: s.active }));
  const ev = await brevo(env, "/smtp/statistics/events?limit=100&days=7&sort=desc");
  out.events_status = ev.status;
  const tally = {}; const sample = [];
  for (const e of ev.body?.events || []) {
    const k = `${e.event}${e.reason ? ":" + String(e.reason).slice(0, 80) : ""}`;
    tally[k] = (tally[k] || 0) + 1;
    if (sample.length < 15) sample.push({ date: e.date, event: e.event, to: mask(e.email), subject: String(e.subject || "").slice(0, 50), reason: e.reason ? String(e.reason).slice(0, 160) : undefined });
  }
  out.event_tally_7d = tally; out.recent_events = sample;
  if (!ev.body?.events) out.events_message = ev.body?.message;
  const agg = await brevo(env, "/smtp/statistics/aggregatedReport?days=7");
  out.aggregated_7d = agg.status === 200 ? agg.body : { status: agg.status };
  try {
    const r = await env.DB.prepare("SELECT substr(created_at,1,10) d, COUNT(*) n FROM otp_codes WHERE purpose='password_reset' GROUP BY d ORDER BY d DESC LIMIT 10").all();
    out.reset_requests_by_day = r.results;
  } catch (e) { out.db_error = String(e.message || e).slice(0, 100); }
  return json(out);
}
