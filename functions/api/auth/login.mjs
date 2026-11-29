// POST /api/auth/login — email + password → session cookie.
import { json, badRequest, unavailable, readJson, setSessionCookie } from '../../lib/http.mjs';
import { verifyPassword, createSession, checkAdminLockout, uuid, nowIso } from '../../lib/auth.mjs';

export async function onRequestPost({ request, env }) {
  const body = await readJson(request);
  if (!body) return badRequest('Invalid JSON body');
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email || !password) return badRequest('Email and password are required');

  const clientIp = request.headers.get('CF-Connecting-IP') ||
                   request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
                   '127.0.0.1';
  const rlId = `member:${email}`;
  try {
    // Brute-force guard (m3): reuses the login-attempt ledger; keyed by email, not by IP alone,
    // so a shared mobile-network IP cannot lock out other members.
    const lock = await checkAdminLockout(env.DB, rlId, `member-ip:${clientIp}:${email}`);
    if (lock.locked) {
      return json({ error: 'Too many attempts. Please wait a few minutes.', reason: 'rate_limited', retry_after_seconds: lock.remainingSeconds }, 429,
        { 'Retry-After': String(lock.remainingSeconds) });
    }
    const user = await env.DB.prepare(
      'SELECT id, password_hash, email_verified, name, surname, role FROM profiles WHERE email = ?'
    ).bind(email).first();

    // Same message for unknown email and wrong password (no account enumeration).
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      await env.DB.prepare('INSERT INTO admin_login_attempts (id, identifier, attempted_at, success) VALUES (?, ?, ?, 0)').bind(uuid(), rlId, nowIso()).run();
      return json({ error: 'Invalid email or password', reason: 'invalid_credentials' }, 401);
    }
    if (!user.email_verified) {
      return json({
        error: 'Email not verified',
        reason: 'email_not_verified',
        needs_verification: true,
        email,
      }, 403);
    }

    const nowMs = typeof env.NOW_MS === 'number' ? env.NOW_MS : Date.now();
    const { token, expires } = await createSession(
      env.DB,
      user.id,
      request.headers.get('User-Agent') || '',
      nowMs,
    );
    return json(
      {
        ok: true,
        id: user.id,
        name: user.name,
        surname: user.surname || '',
        role: user.role || 'member',
        token,
        expires_at: expires,
      },
      200,
      { 'Set-Cookie': setSessionCookie(token, expires) },
    );
  } catch (err) {
    console.error('Member login error:', err);
    return unavailable('Server problem, please try again', 'server_error');
  }
}
