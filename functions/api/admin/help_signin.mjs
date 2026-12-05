// /api/admin/help_signin — leader fallback so no member is ever locked out.
//   GET  ?q=<name or email>        search members (max 10)
//   POST {user_id}                 issue a single-use 6-digit code (15 min, hashed, 5 attempts)
// The member enters it in the normal "enter code + new password" step (/api/auth/reset_password).
// Audited in reset_code_audit + admin_audit (never the code). Leaders never see or set the password.
import { json, badRequest, forbidden, notFound, readJson, uuid } from '../../lib/http.mjs';
import { requireUser, requireAdmin, generateOtp, hashOtp, OTP_RESET_TTL_MS } from '../../lib/auth.mjs';

export const LEADER_MAX_CODES_PER_HOUR = 10;
const NO_STORE = { 'Cache-Control': 'no-store' };

export async function onRequestGet({ request, env }) {
  const { user, response } = await requireUser(request, env);
  if (response) return response;
  if (!requireAdmin(user)) return forbidden('Admin access required');
  const q = (new URL(request.url).searchParams.get('q') || '').trim().toLowerCase();
  if (q.length < 2) return badRequest('Type at least 2 letters of a name or email');
  const like = `%${q.replace(/[%_]/g, '')}%`;
  const { results } = await env.DB.prepare(
    `SELECT id, name, surname, email FROM profiles
      WHERE COALESCE(is_smoke_test, 0) = 0 AND (lower(email) LIKE ? OR lower(name) LIKE ? OR lower(COALESCE(surname,'')) LIKE ?)
      ORDER BY name LIMIT 10`
  ).bind(like, like, like).all();
  return json({ members: results || [] }, 200, NO_STORE);
}

export async function onRequestPost({ request, env }) {
  const { user, response } = await requireUser(request, env);
  if (response) return response;
  if (!requireAdmin(user)) return forbidden('Admin access required');
  const body = await readJson(request);
  const targetId = String(body?.user_id || '').trim();
  if (!targetId) return badRequest('user_id is required');

  const nowMs = typeof env.NOW_MS === 'number' ? env.NOW_MS : Date.now();
  const hourAgo = new Date(nowMs - 3600 * 1000).toISOString();
  const cnt = await env.DB.prepare('SELECT COUNT(*) AS n FROM reset_code_audit WHERE issued_by = ? AND created_at >= ?').bind(user.id, hourAgo).first();
  if (Number(cnt?.n || 0) >= LEADER_MAX_CODES_PER_HOUR) {
    return json({ ok: false, error: 'Too many codes issued this hour. Please try again later.', reason: 'rate_limited' }, 429, { 'Retry-After': '600' });
  }

  const target = await env.DB.prepare('SELECT id, name, surname, email FROM profiles WHERE id = ?').bind(targetId).first();
  if (!target) return notFound('Member not found');

  const otpId = uuid();
  const code = generateOtp();
  const createdAt = new Date(nowMs).toISOString();
  const expires = new Date(nowMs + OTP_RESET_TTL_MS).toISOString();
  const display = [target.name, target.surname].filter(Boolean).join(' ').trim() || 'Member';
  await env.DB.batch([
    env.DB.prepare("DELETE FROM otp_codes WHERE user_id = ? AND purpose = 'password_reset'").bind(target.id),
    env.DB.prepare("INSERT INTO otp_codes (id, user_id, code, purpose, expires_at, created_at) VALUES (?, ?, ?, 'password_reset', ?, ?)")
      .bind(otpId, target.id, await hashOtp(otpId, code), expires, createdAt),
    env.DB.prepare('INSERT INTO reset_code_audit (id, issued_by, target_user_id, otp_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(uuid(), user.id, target.id, otpId, createdAt),
    env.DB.prepare("INSERT INTO admin_audit (id, admin_id, action, target_user_id, target_display_name, created_at) VALUES (?, ?, 'help_signin_code', ?, ?, ?)")
      .bind(uuid(), user.id, target.id, display, createdAt),
  ]);
  return json({
    ok: true,
    code,
    expires_at: expires,
    member: { id: target.id, name: display, email: target.email },
    share_text: `Hi ${target.name || ''}, your ForgeHouse 50 sign-in code is ${code}. In the app tap "Forgot password?", enter your email, then use this code to choose a new password. It works once and expires in 15 minutes.`,
  }, 200, NO_STORE);
}
