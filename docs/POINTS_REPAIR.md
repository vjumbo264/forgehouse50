# Points repair report (fix_round_nov29 / m1)

- Mode: **DRY RUN (nothing changed)**
- Run at: 2026-11-29T18:30:55.092Z
- Reason on ledger rows: "reading points missing, repaired Nov 2026"
- Members scanned: 19
- Members affected: 0
- Points that would be credited: 0

Only genuinely completed days (final chapter reached) with a missing `reading_completed` / `daily_streak` / `programme_completed` ledger row are listed. Quiz points, catch-up streak rules, admin-marked days, admin and smoke-test accounts are never touched. Idempotent: running again changes nothing.

| Member (id, first name) | Missing awards | Would credit | Total before | Total after |
|---|---|---|---|---|
