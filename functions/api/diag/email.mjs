// GET /api/diag/email — read-only Brevo account/deliverability diagnostics (OTP incident Dec 5).
// Gated: requires header X-Diag-Token whose SHA-256 equals DIAG_TOKEN_SHA256. The token is stored as the OTP_DIAG_TOKEN Actions secret (hash only here).
import { json, forbidden } from "../../lib/http.mjs";

const DIAG_TOKEN_SHA256 = "318bbe6c794072a646b53441adc49fbc304af5dc256486be3ca07a01a3fc9330";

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
  const url = new URL(request.url);
  const out = { key_configured: !!env.BREVO_API_KEY };
  if (url.searchParams.get("probe") === "1" && url.searchParams.get("send") === "1" && env.BREVO_API_KEY) {
    // Probe: one transactional email to Victor's own sender address only (never a member). Reports raw provider status.
    const r = await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ sender: { name: "Forgehouse 50", email: "vjumbo264@gmail.com" }, to: [{ email: "vjumbo264+otpprobe@gmail.com" }], subject: "ForgeHouse 50 delivery probe", htmlContent: "<p>Delivery probe. No action needed.</p>" }),
    });
    let b = null; try { b = await r.json(); } catch {}
    out.probe = { status: r.status, code: b?.code, message: b?.message, messageId: b?.messageId ? "present" : undefined };
  }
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
  const days = Math.min(30, Math.max(1, parseInt(url.searchParams.get("days") || "7", 10) || 7));
  const ev = await brevo(env, `/smtp/statistics/events?limit=100&days=${days}&sort=desc`);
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
  try {
    const day = new Date().toISOString().slice(0, 10);
    const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const t = await env.DB.prepare("SELECT kind, status, COUNT(*) n FROM email_log WHERE created_at >= ? GROUP BY kind, status").bind(since).all();
    out.email_log_24h = t.results;
    const d = await env.DB.prepare("SELECT substr(created_at,1,10) d, kind, COUNT(*) n FROM email_log WHERE status='sent' GROUP BY d, kind ORDER BY d DESC LIMIT 40").all();
    out.email_log_sent_by_day = d.results;
    const g = await env.DB.prepare("SELECT COUNT(*) n FROM email_log WHERE kind='guard' AND created_at >= ?").bind(day).first();
    out.quota_warn_today = Number(g?.n || 0);
    out.email_daily_limit = Number(env.EMAIL_DAILY_LIMIT) || 300;
  } catch (e) { out.email_log_error = String(e.message || e).slice(0, 100); }
  return json(out);
}
