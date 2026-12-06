# OTP email incident, Dec 5 2026

## Findings (o0)
- Brevo account: key valid (HTTP 200), free plan, daily limit 300, sender `v***@g***.com` active. No blocks, bounces, spam reports or deferrals ever reported.
- A probe and a test reset code sent through the live backend were accepted (HTTP 201) and shown **delivered** by Brevo.
- In the 7 days before the tests Brevo had **0 requests**, including Victor's reproduction: the request never reached the provider.
- D1: 19 profiles, all emails lower-case/trimmed, column is NOCASE, so a format mismatch is ruled out. Last stored password_reset code before the incident: Nov 18.
- Code path: an email with no matching member profile returns "sent" and sends nothing (anti-enumeration). The app then shows "Code sent". This is the only path that fits "no email, no error, nothing at the provider". The affected address could not be confirmed (no request logs existed). No code regression was found in git history since Nov 10; no provider fault was found.
- Root cause statement: no provider or code-delivery failure exists today; failed or unmatched requests were invisible (no send log, success shown for unmatched addresses, failure only visible as 503 generic text). The new `email_log` records `no_account` requests so the next report is diagnosable.

## Changes
email_log table; results sent/cooldown/delivery_failed (424 so existing apps show the message); 60 s cooldown, 5 codes/hour/email, 15 min validity, hashed codes, 5 attempts, atomic idempotent resend; quota guard at 80% (reset codes only); leader one-time code (`/help-signin.html`, `/api/admin/help_signin`); daily + post-deploy health check (`otp-health.yml`, deploy.yml).

## Quota numbers
Brevo free limit 300/day. Last 30 days: about 10 emails in total apart from incident tests (peak 1-2/day). Headroom for ~150 members: even if every member requested 2 codes in one day (300) the guard keeps reset codes flowing; normal load is under 5% of the limit.

## Verification
test/otp_incident_test.mjs (unit) and scripts/otp_live_test.mjs (live, throwaway member, deleted afterwards): all checks pass, including provider-reported delivered, cooldown, wrong/used code, session revocation, leader code. delivery_failed is verified in unit tests only (never simulated live).

## What only Victor can do
Nothing is required. Recommended: rotate the GitHub token and Cloudflare token (they were pasted in chat). Optional: authenticate a domain in Brevo (SPF/DKIM) for better inbox placement than a gmail.com sender.
