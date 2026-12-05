// OTP email health check: fails (exit 1 => red run) when the provider key is invalid, the sender is not active,
// remaining daily quota is low, or recent password-reset sends are failing. Never prints secrets.
const TOKEN = process.env.OTP_DIAG_TOKEN;
const BASE = (process.env.TEST_URL || 'https://forgehouse50.pages.dev').replace(/\/+$/, '');
if (!TOKEN) { console.error('OTP_DIAG_TOKEN missing'); process.exit(1); }
const r = await fetch(`${BASE}/api/diag/email?days=1`, { headers: { 'X-Diag-Token': TOKEN } });
if (!r.ok) { console.error(`Diagnostics endpoint returned HTTP ${r.status}`); process.exit(1); }
const d = await r.json();
const problems = [];
if (!d.key_configured) problems.push('Brevo API key is not configured on the deployment');
if (d.account_status !== 200) problems.push(`Brevo account call returned HTTP ${d.account_status} (key invalid, revoked or account blocked)`);
if (!(d.senders || []).some((s) => s.active)) problems.push('No active (verified) Brevo sender');
const limit = d.email_daily_limit || 300;
const credits = (d.plan || []).find((p) => p.creditsType === 'sendLimit')?.credits;
if (typeof credits === 'number' && credits < Math.ceil(limit * 0.1)) problems.push(`Brevo remaining daily credits low: ${credits}`);
const rows = d.email_log_24h || [];
const n = (k, st) => rows.filter((x) => x.kind === k && x.status === st).reduce((a, x) => a + x.n, 0);
const sent = n('password_reset', 'sent'), failed = n('password_reset', 'failed');
if (failed >= 3 && failed > sent) problems.push(`Password-reset sends failing: ${failed} failed vs ${sent} sent in 24h`);
const sentAll = rows.filter((x) => x.status === 'sent').reduce((a, x) => a + x.n, 0);
if (sentAll >= Math.floor(limit * 0.8)) problems.push(`Daily email count ${sentAll} reached 80% of limit ${limit}`);
console.log(JSON.stringify({ account_status: d.account_status, plan: d.plan, senders_active: (d.senders || []).filter((s) => s.active).length, reset_sent_24h: sent, reset_failed_24h: failed, sent_24h: sentAll, limit }));
if (problems.length) { console.error('OTP EMAIL HEALTH PROBLEMS:\n- ' + problems.join('\n- ')); process.exit(1); }
console.log('OTP email health OK');
