// POST /api/auth/forgot_password — send password reset OTP code.
// Stable results (field `result`): "sent" | "cooldown" | "delivery_failed".
// Unknown emails get the same "sent" answer without sending anything (no account enumeration).
import { json, badRequest, unavailable, readJson, uuid } from "../../lib/http.mjs";
import { generateOtp, hashOtp, OTP_RESET_TTL_MS, RESET_RESEND_COOLDOWN_MS, RESET_MAX_PER_HOUR } from "../../lib/auth.mjs";
import { sendEmail, resetPasswordEmailHtml, logEmail, addrHash } from "../../lib/email.mjs";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const DELIVERY_FAILED_MESSAGE =
  "We could not send the code right now. Please try again in a few minutes, or ask a leader to help you.";

function cooldown(waitSec, message) {
  return json(
    { ok: false, result: "cooldown", error: message, reason: "rate_limited", retry_after: waitSec },
    429,
    { "Retry-After": String(waitSec) },
  );
}

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest("Invalid JSON body");

  const email = String(body.email || "").trim().toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return badRequest("A valid email address is required");

  try {
    const nowMs = typeof env.NOW_MS === "number" ? env.NOW_MS : Date.now();
    const user = await env.DB.prepare("SELECT id, name, email_verified FROM profiles WHERE email = ?")
      .bind(email)
      .first();

    if (!user) {
      await logEmail(env, { kind: "password_reset", status: "no_account", to: email });
      return json({ ok: true, result: "sent", message: "If an account exists for that email, a password reset code has been sent." });
    }

    // Hourly cap per address (counts codes actually sent).
    const ah = await addrHash(email);
    const hourAgo = new Date(nowMs - 3600 * 1000).toISOString();
    const hr = await env.DB.prepare(
      "SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM email_log WHERE addr_hash = ? AND kind = 'password_reset' AND status = 'sent' AND created_at >= ?"
    ).bind(ah, hourAgo).first();
    if (Number(hr?.n || 0) >= RESET_MAX_PER_HOUR) {
      const oldestMs = Date.parse(hr.oldest);
      const waitSec = Math.max(1, Math.ceil((oldestMs + 3600 * 1000 - nowMs) / 1000));
      return cooldown(waitSec, "Too many reset codes requested. Please try again later or ask a leader to help you.");
    }

    // Atomic: drop older codes, then insert only if no fresh code exists (idempotent against double taps).
    const cutoff = new Date(nowMs - RESET_RESEND_COOLDOWN_MS).toISOString();
    const otpId = uuid();
    const code = generateOtp();
    const stored = await hashOtp(otpId, code);
    const expires = new Date(nowMs + OTP_RESET_TTL_MS).toISOString();
    const createdAt = new Date(nowMs).toISOString();
    const res = await env.DB.batch([
      env.DB.prepare("DELETE FROM otp_codes WHERE user_id = ? AND purpose = 'password_reset' AND (created_at <= ? OR consumed_at IS NOT NULL)")
        .bind(user.id, cutoff),
      env.DB.prepare(
        `INSERT INTO otp_codes (id, user_id, code, purpose, expires_at, created_at)
         SELECT ?, ?, ?, 'password_reset', ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM otp_codes WHERE user_id = ? AND purpose = 'password_reset' AND created_at > ?)`
      ).bind(otpId, user.id, stored, expires, createdAt, user.id, cutoff),
    ]);
    if (!res?.[1]?.meta?.changes) {
      const recent = await env.DB.prepare(
        "SELECT created_at FROM otp_codes WHERE user_id = ? AND purpose = 'password_reset' ORDER BY created_at DESC LIMIT 1"
      ).bind(user.id).first();
      const createdMs = recent ? Date.parse(recent.created_at) : nowMs;
      const waitSec = Math.max(1, Math.ceil((RESET_RESEND_COOLDOWN_MS - (nowMs - createdMs)) / 1000));
      return cooldown(waitSec, `Please wait ${waitSec}s before requesting another reset code.`);
    }

    const mailResult = await sendEmail(env, {
      to: email,
      subject: "Reset your ForgeHouse 50 password",
      html: resetPasswordEmailHtml(code, user.name),
      kind: "password_reset",
      essential: true,
    });
    if (!mailResult?.ok) {
      await env.DB.prepare("DELETE FROM otp_codes WHERE id = ?").bind(otpId).run();
      // 424 (not 5xx) so already-installed app builds show this message instead of a generic server error.
      return json(
        { ok: false, result: "delivery_failed", error: DELIVERY_FAILED_MESSAGE, reason: "email_delivery_failed", unavailable: true },
        424,
      );
    }

    return json({ ok: true, result: "sent", message: "If an account exists for that email, a password reset code has been sent." });
  } catch (err) {
    console.error("Forgot password error:", err);
    return unavailable("Server problem, please try again", "server_error");
  }
}
