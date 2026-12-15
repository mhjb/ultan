# Ultan

A catalogue and circulation system for a small library, built to replace Koha. Staff catalogue books (MARC, Library of Congress classification), check items in and out, manage borrowers and holds, and print spine labels. Borrowers search the public catalogue and manage their loans online.

Library names, hostnames and branding are not in this repo: each instance sets them in its settings and its own `wrangler.jsonc`.

## Stack

TypeScript · [Hono](https://hono.dev) with server-rendered JSX · htmx · Cloudflare Workers, D1 and R2 · Drizzle ORM · Vitest

The app lives in `app/`. Business rules are pure functions in `app/src/domain`; migrations are in `app/migrations`.

## Run locally

Needs Node 22 or later.

```sh
cd app
npm ci
cp .dev.vars.example .dev.vars   # keep ALLOW_DEV_SIGN_IN=1 for local sign-in
npx wrangler d1 migrations apply DB --local --config wrangler.example.jsonc
npm run dev
```

Open http://localhost:8787 and go to `/auth/dev` to sign in as staff.

To run against an instance's real D1 and R2, put its config in `app/wrangler.jsonc` (gitignored) and use `npm run dev:staging`.

Before pushing, run `npm run check` (typecheck, lint, branding check, unit and Workers tests).

## Deploy

Every push to `main` runs `.github/workflows/check.yml`. If the checks and the secret scan pass, it writes `app/wrangler.jsonc` from the `WRANGLER_CONFIG` secret, applies D1 migrations, and runs `wrangler deploy`. It needs the `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets. Pull requests run the checks only.

## Contributing

Read `AGENTS.md` first. It covers requirement IDs, versioning, and what "done" means.
