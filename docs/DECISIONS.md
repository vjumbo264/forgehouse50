
## Dec 5-6 OTP incident
- delivery_failed returns HTTP 424: installed apps (v52) show server text for 4xx but a generic message for 5xx. No app update; no Retry button.
- Diagnostics gated by a hash of a dedicated Actions secret (OTP_DIAG_TOKEN); no Brevo secret was touched.
- Leader tool is a standalone page (/help-signin.html) because the admin dashboard is a compiled bundle without source in the repo.
- Quota guard pauses signup verification emails at 80% of the daily limit, as specified.
- Live test recovers the code from its hash for a throwaway member only.
