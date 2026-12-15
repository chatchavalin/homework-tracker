# Recovery & backup runbook — Homework Tracker

Owner-facing. Targets: **RPO 24 hours**, **RTO 2 hours**.
Status of every step below is **UNVERIFIED** until a restore exercise has actually been run.

## What must be recoverable

| Component | Where it lives | Recovery method | Verified? |
|---|---|---|---|
| Task/exam/note rows | Supabase Postgres (`tasks`, `exams`, `exam_topics`, `notes`, `pending_intake`) | Supabase dashboard backup / `pg_dump` | ❌ unverified |
| Homework photos + attachments | Supabase Storage (referenced by `tasks.image_url`) | Storage bucket export | ❌ unverified |
| App + API source | GitHub `chatchavalin/homework-tracker` (`main`) | clone at the released SHA | ✅ git history |
| Deployment | Vercel project (auto-deploy on `main`) | redeploy the SHA | ✅ documented |
| Supabase URL/anon key | hardcoded in `index.html` (public by design) | read from the repo | ✅ |
| Server env vars | Vercel project settings: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CLASSROOM_INTAKE_SECRET`, `CLASSROOM_ICS_URL`, Telegram bot token + chat ids | Vercel env export / password manager | ❌ unverified (not exported) |
| Gemini key | each browser's `localStorage('ht_apikey')` | re-enter in Settings | ⚠️ per device |
| Classroom Gmail Apps Script | script.google.com (`miki-classroom-import.gs`) | re-paste repo file + re-create time trigger | ❌ unverified |
| Exam calendar Apps Script | script.google.com (`exam-calendar-import.gs`) | re-paste repo file + re-create time trigger | ❌ unverified |
| Offline pending edits | browser `localStorage('ht_pending_mutations')` | lost with the device — mitigate by syncing before switching phones | ⚠️ no backup possible |
| Telegram cron | `.github/workflows/notify.yml` + repo secrets | repo + Actions secrets | ❌ unverified (secrets not exported) |

## Daily backup (to set up, not yet verified)

1. Supabase → Project Settings → Database → confirm the plan's automatic backups and their retention.
2. Nightly logical dump to a private off-device location:
   `pg_dump "$SUPABASE_DB_URL" --no-owner --format=custom -f homework-$(date +%F).dump`
3. Weekly Storage export of the `images`/attachment bucket.
4. Keep the last 30 daily dumps + 12 weekly exports; encrypt at rest.
5. Record the dump's date, size and sha256 in a plain text log so a restore can be sanity-checked.

Do not store dumps in the public GitHub repo or in the Vercel deployment.

## Restore sequence (target ≤ 2h)

1. **Decide the point in time.** Pick the newest dump that predates the damage.
2. **Restore schema + data** into a *separate* Supabase project first (never straight over production).
3. **Restore attachments** into the matching bucket; verify a sample of `image_url` values resolve.
4. **Restore configuration** in the new project: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CLASSROOM_INTAKE_SECRET`, `CLASSROOM_ICS_URL`, Telegram token/chat ids.
5. **Deploy the matching app SHA** (`git checkout <sha>` → Vercel redeploy) so frontend and schema agree.
6. **Validate**: open the app, count tasks/exams/notes per child, open one task with a photo, mark one task done, confirm it persists after reload.
7. **Keep automation paused** until an authorized operator verifies the isolated staging target and synthetic feed. Run `/api/classroom-sync` twice with identical input using the scheduler’s server-side Authorization bearer header (see `api-auth-rollout.md`), never a URL key. Require zero second-run imports, identical task IDs and counts, preserved completion flags, and no unresolved matches. Re-enable production schedules only after validating caller configuration and reconciling legacy rows.
8. **Repoint** the custom domain / Vercel alias to the restored deployment.

## Quarterly restore exercise

This is a **planned drill**, not evidence of a completed or live recovery. No production project,
database, bucket, deployment, or family data should be touched for the exercise. Until a dated
throwaway restore has been completed and its evidence recorded below, all restore capabilities and
the 2-hour RTO remain unverified targets.

Before starting, obtain an authorized, recent database dump and Storage export, record their source
and timestamps, and confirm a throwaway Supabase project is available. If either backup artifact or
the isolated project is unavailable, stop and record the blocker; do not substitute production.

- [ ] Restore the dump into a throwaway Supabase project; record start/end time and any errors.
- [ ] Compare row counts with the counts recorded at backup time (tasks, exams, notes); do not query production just to create a comparison.
- [ ] Restore the exported attachment sample into the throwaway bucket and confirm its object exists.
- [ ] Boot the matching app SHA against the throwaway project only, using temporary local configuration; do not publish or repoint a domain.
- [ ] Validate read-only app screens and one restored photo. Do not mark a family task done or write to production.
- [ ] Delete the throwaway project and confirm deletion.
- [ ] Record the elapsed time — if above 2 hours, fix the slowest step before the next quarter.

### Exercise record

| Date | Operator | Backup timestamp/SHA-256 | Throwaway project (redacted identifier) | Elapsed | Outcome / blockers |
|---|---|---|---|---|---|
| Not run | — | — | — | — | No live recovery has been performed. |

## Known gaps

- No automated backup job exists yet; only whatever the Supabase plan provides.
- Server env vars and GitHub Actions secrets have no documented export — losing the laptop means re-issuing the Telegram token and Classroom feed URL.
- `localStorage` drafts (offline queue, Gemini key, theme) cannot be backed up centrally.
- A restore has never been performed, so RTO 2h is a target, not a measurement.
