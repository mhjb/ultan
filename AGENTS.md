# Library system

Read local/SPEC.md before any new feature. Requirement IDs (CIRC-2, OPAC-4…) are the unit of work: name tests and commits after them.

The application lives in `app/`.

## Stack
TypeScript (strict) · Hono with server-side JSX · HTMX · Cloudflare Workers + D1 · Drizzle ORM · Vitest + @cloudflare/vitest-pool-workers · Playwright · marcjs · bwip-js

## Rules
- Business rules live in app/src/domain as pure functions with unit tests. No Workers APIs there.
- No library-specific names, hostnames, emails or branding anywhere in this repo: read them from settings or instance config (BRAND). Tests use "Example Library".
- Never edit an applied migration; add a new numbered one.
- Store dates as UTC ISO strings; compute due dates in the library's configured time zone.
- Validate every request body and external response with Zod.
- Server-rendered HTML first; JavaScript only to enhance. No client framework.
- Never put real patron data in code, tests, fixtures or prompts.
- Keep records Koha-compatible (KOHA-1 to KOHA-3); Koha source in ../koha-ref is for reading behaviour only, never copy its code.
- Classification is Library of Congress throughout.
- Visual style: follow ../house-style/SKILL.md (tokens in ../house-style/tokens.json); see HOUSE-1 to HOUSE-4 in local/SPEC.md. Never hard-code a hex value that is not in tokens.json.
- D1 has no interactive transactions: writes that must succeed together go in one db.batch(); never db.transaction() or BEGIN in application code.
- The FTS5 table lives in a hand-written migration and is never declared in the Drizzle schema.
- Cron triggers run in UTC: schedule both possible UTC hours and act only when it is the configured local hour.
- Jobs over the whole catalogue (cover fetch, reindex, backfills) run in resumable batches, never in one request.
- CSRF tokens protect every state-changing request, staff and borrower alike.
- Koha exports stay outside this workspace. migrate and reconcile take input and output directories; reconcile prints counts and ids only.

## Version
`app/package.json` and `app/src/lib/version.ts` stay in lockstep. The footer shows `v` plus that number. Patch for each commit-sized change; minor for a new feature; major only for a breaking change.

## Done means
`npm run check` passes (typecheck, lint, unit, integration, branding check), new behaviour has tests named after its requirement ID, and local/SPEC.md is updated if behaviour changed. The coverage script skips cleanly when local/SPEC.md is absent.
