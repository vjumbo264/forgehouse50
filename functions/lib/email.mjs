// Transactional email helper — Brevo (https://api.brevo.com/v3/smtp/email).
//
// Sender is the verified single sender "Forgehouse 50 <vjumbo264@gmail.com>",
// verified in Brevo (no domain authentication required for a single sender).
// The Brevo API key lives exclusively in the BREVO_API_KEY Pages secret.

const SENDER_EMAIL = 'vjumbo264@gmail.com';
const SENDER_NAME = 'Forgehouse 50';

export const DEFAULT_DAILY_LIMIT = 300;       // Brevo free plan
export const QUOTA_GUARD_RATIO = 0.8;         // above this, only password-reset codes are sent
const SEND_TIMEOUT_MS = 8000;

async function sha256Hex(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
export async function addrHash(email) {
  return (await sha256Hex('fh50-email:' + String(email || '').trim().toLowerCase())).slice(0, 32);
}
export function maskAddr(email) {
  const s = String(email || ''); const i = s.indexOf('@');
  if (i < 1) return '?';
  return `${s[0]}***@${s[i + 1] || '?'}***${s.slice(s.lastIndexOf('.'))}`;
}
function nowMsOf(env) { return typeof env.NOW_MS === 'number' ? env.NOW_MS : Date.now(); }

// Never throws: logging must not break sending (table may not exist for a moment during a deploy).
export async function logEmail(env, { kind, status, providerStatus = null, messageId = null, errorCode = null, to = '' }) {
  try {
    await env.DB.prepare(
      'INSERT INTO email_log (id, created_at, kind, status, provider_status, message_id, error_code, addr_hash, addr_masked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).bind(crypto.randomUUID(), new Date(nowMsOf(env)).toISOString(), kind, status, providerStatus, messageId, errorCode,
      to ? await addrHash(to) : null, to ? maskAddr(to) : null).run();
  } catch (e) { console.error('email_log write failed', String(e?.message || e).slice(0, 120)); }
}

export function dailyLimit(env) {
  const n = Number(env.EMAIL_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_LIMIT;
}
export async function sentToday(env) {
  try {
    const day = new Date(nowMsOf(env)).toISOString().slice(0, 10);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM email_log WHERE status = 'sent' AND created_at >= ?").bind(day).first();
    return Number(row?.n || 0);
  } catch { return 0; }
}

// kind: 'password_reset' is essential (always attempted). Anything else is paused once the day's sends reach 80 % of the limit.
export async function sendEmail(env, { to, subject, html, kind = 'other', essential = kind === 'password_reset' }) {
  if (!env.BREVO_API_KEY) {
    await logEmail(env, { kind, status: 'failed', errorCode: 'no_api_key', to });
    return { ok: false, error: 'BREVO_API_KEY not configured', code: 'no_api_key' };
  }
  const limit = dailyLimit(env);
  const used = await sentToday(env);
  if (used >= Math.floor(limit * QUOTA_GUARD_RATIO)) {
    const day = new Date(nowMsOf(env)).toISOString().slice(0, 10);
    try {
      const w = await env.DB.prepare("SELECT 1 AS x FROM email_log WHERE kind = 'guard' AND status = 'warn_80' AND created_at >= ? LIMIT 1").bind(day).first();
      if (!w) await logEmail(env, { kind: 'guard', status: 'warn_80', errorCode: `used_${used}_of_${limit}` });
    } catch {}
    if (!essential) {
      await logEmail(env, { kind, status: 'skipped_quota', errorCode: 'quota_reserved', to });
      return { ok: false, error: 'Email paused: daily quota reserved for password-reset codes', code: 'quota_reserved', skipped: true };
    }
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), SEND_TIMEOUT_MS);
  try {
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'api-key': env.BREVO_API_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
      body: JSON.stringify({ sender: { name: SENDER_NAME, email: SENDER_EMAIL }, to: [{ email: to }], subject, htmlContent: html }),
    });
    let body = null;
    try { body = await resp.json(); } catch {}
    if (!resp.ok) {
      const code = String(body?.code || `http_${resp.status}`).slice(0, 60);
      await logEmail(env, { kind, status: 'failed', providerStatus: resp.status, errorCode: code, to });
      return { ok: false, error: `Brevo error ${resp.status}`, status: resp.status, code };
    }
    const messageId = body?.messageId ? String(body.messageId).slice(0, 120) : null;
    await logEmail(env, { kind, status: 'sent', providerStatus: resp.status, messageId, to });
    return { ok: true, status: resp.status, messageId };
  } catch (e) {
    const code = e?.name === 'AbortError' ? 'timeout' : 'network_error';
    await logEmail(env, { kind, status: 'failed', errorCode: code, to });
    return { ok: false, error: code, code };
  } finally {
    clearTimeout(timer);
  }
}

export function otpEmailHtml(code, name = '') {
  const greeting = name ? `Hi ${escapeHtml(name)},` : 'Hello,';
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#0f1216;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px;">
    <div style="text-align:center;margin-bottom:24px;">
      <span style="font-size:22px;font-weight:700;color:#f5f1e8;letter-spacing:0.5px;">ForgeHouse <span style="color:#c9a227;">50</span></span>
      <div style="color:#8b93a1;font-size:12px;margin-top:4px;">Read the New Testament in 50 Reading Days</div>
    </div>
    <div style="background:#171c23;border:1px solid #262d38;border-radius:14px;padding:28px 24px;">
      <p style="color:#e8e4da;font-size:15px;margin:0 0 8px;">${greeting}</p>
      <p style="color:#b6bdc9;font-size:14px;line-height:1.55;margin:0 0 20px;">
        Your ForgeHouse 50 verification code is below. It expires in <strong style="color:#e8e4da;">10 minutes</strong>.
      </p>
      <div style="text-align:center;margin:24px 0;">
        <span style="display:inline-block;font-size:34px;font-weight:700;letter-spacing:10px;color:#c9a227;background:#0f1216;border:1px solid #2c3542;border-radius:12px;padding:14px 24px 14px 34px;">${code}</span>
      </div>
      <p style="color:#8b93a1;font-size:12px;line-height:1.5;margin:20px 0 0;">
        If you didn't create a ForgeHouse 50 account, you can safely ignore this email.
      </p>
    </div>
    <p style="color:#5c6470;font-size:11px;text-align:center;margin:20px 0 0;">
      Sent from ForgeHouse 50. &copy; ForgeHouse Global.
    </p>
  </div>
</body></html>`;
}

export function resetPasswordEmailHtml(code, name = "") {
  const greeting = name ? `Hi ${escapeHtml(name)},` : "Hello,";
  return `<!doctype html><html><body style="margin:0;padding:0;background:#0f1216;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:520px;margin:0 auto;padding:32px 24px;">
    <div style="text-align:center;margin-bottom:24px;">
      <span style="font-size:22px;font-weight:700;color:#f5f1e8;letter-spacing:0.5px;">ForgeHouse <span style="color:#c9a227;">50</span></span>
      <div style="color:#8b93a1;font-size:12px;margin-top:4px;">Read the New Testament in 50 Reading Days</div>
    </div>
    <div style="background:#171c23;border:1px solid #262d38;border-radius:14px;padding:28px 24px;">
      <p style="color:#e8e4da;font-size:15px;margin:0 0 8px;">${greeting}</p>
      <p style="color:#b6bdc9;font-size:14px;line-height:1.55;margin:0 0 20px;">
        Use the 6-digit code below to reset your ForgeHouse 50 password. It expires in <strong style="color:#e8e4da;">15 minutes</strong>.
      </p>
      <div style="text-align:center;margin:24px 0;">
        <span style="display:inline-block;font-size:34px;font-weight:700;letter-spacing:10px;color:#c9a227;background:#0f1216;border:1px solid #2c3542;border-radius:12px;padding:14px 24px 14px 34px;">${code}</span>
      </div>
      <p style="color:#8b93a1;font-size:12px;line-height:1.5;margin:20px 0 0;">
        If you didn't request a password reset, you can safely ignore this email. Your password will not change until you enter this code and choose a new one.
      </p>
    </div>
    <p style="color:#5c6470;font-size:11px;text-align:center;margin:20px 0 0;">
      Sent from ForgeHouse 50. &copy; ForgeHouse Global.
    </p>
  </div></body></html>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
