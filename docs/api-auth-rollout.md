# API authentication rollout prerequisites

These changes intentionally do not alter Supabase RLS, family authorization, or credentials. All calls use existing server-side configuration; no live configuration was inspected or changed.

## Required configuration

- **Vercel Environment Variables:** `CRON_SECRET` (required; generate one high-entropy random value). Apply to every deployed environment that runs cron endpoints. Use the same value as the GitHub Actions repository secret named `CRON_SECRET`.
- **Vercel Environment Variables:** `CLASSROOM_INTAKE_SECRET` (required for `/api/classroom-intake`, `/api/exam-intake`, and `/api/classroom-sync`). Provision the same value in whichever external scheduled caller runs Classroom/Calendar imports. Send `Authorization: Bearer <value>`; never put it in a URL/query string. No Apps Script caller exists in this repository, so caller migration/provisioning remains a prerequisite if one is configured elsewhere.
- **Vercel Environment Variables:** `TELEGRAM_WEBHOOK_SECRET` must be configured with the same secret token used when registering Telegram's webhook. Telegram supplies it as `X-Telegram-Bot-Api-Secret-Token`.
- Preserve existing values for `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `CLASSROOM_ICS_URL`, Telegram tokens/chat IDs, and `OPENCODE_GO_API_KEY`; the functions continue using the existing RLS-backed anon key. Do not substitute service-role credentials or change the database authorization model as part of this rollout.

## Endpoint contracts

- `/api/notify` remains a **GET** endpoint suitable for Vercel Cron. It also accepts scheduled GitHub Actions GETs; both require `Authorization: Bearer $CRON_SECRET`. The existing `mode=morning|evening` query is retained and bounded.
- `/api/reset-weekly`, `/api/classroom-intake`, `/api/exam-intake`, `/api/classroom-sync` are GET-only and require `Authorization: Bearer $CRON_SECRET` for reset, or `Authorization: Bearer $CLASSROOM_INTAKE_SECRET` for the three intake/sync endpoints.
- `/api/telegram-webhook` remains Telegram POST-only; missing/mismatched webhook secret is rejected. `/api/parse` remains frontend POST-accessible without a new authentication scheme; image, MIME type, and prompt sizes/types are validated and bounded.
- Rejected auth must occur before outbound fetch/database work. Responses never echo supplied credentials.

## Rollout sequence

1. Provision Vercel `CRON_SECRET`, Vercel `CLASSROOM_INTAKE_SECRET`, Vercel `TELEGRAM_WEBHOOK_SECRET`, and GitHub Actions secret `CRON_SECRET` before releasing this code. Migrate any off-repository scheduler to Authorization bearer headers before the release; avoid query-string credentials.
2. Confirm Telegram webhook registration uses the same webhook secret token. Do not print or commit secret values.
3. Run local mocked/synthetic API regression tests. No live database, external APIs, staging, deploy, or secret access is part of this code change.
4. Deploy only under a separate explicit release request. If a required secret is absent, the protected endpoint intentionally returns 401 (fail closed).

## Input bounds

The Classroom ICS feed is limited to 1,000,000 characters. Import query fields have strict per-field bounds. Parse image base64 is capped at 8,000,000 characters; prompt at 12,000 characters; accepted MIME types are JPEG, PNG, and WebP. Telegram text updates are capped at 4,000 characters.
