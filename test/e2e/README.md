# Local and managed identity acceptance

`corepack pnpm e2e:acceptance` runs the local merchant/public acceptance cases, including logout and authenticated unknown-route regressions. `corepack pnpm e2e` starts a separate owned fixture on port3100; it never reuses a server. `corepack pnpm test:integration` selects every PostgreSQL integration case. Docker is required; missing Docker fails rather than skipping.

The fixture owns an ephemeral labeled PostgreSQL16 container, network=none and a host loopback PostgreSQL relay over owned Docker exec pipes (the image's existing Perl IO runtime, no downloads), a local opaque-session identity service/mail capture, and fixture LLM/evidence. Node workers/Next children preload `transport-guard.cjs`. Chromium uses a loopback-only proxy bypass plus blocked external requests. No managed Auth table is seeded. App UUIDs and `auth_identities` are application-owned tables.

The app composition selects local identity only when `SME_TEST_IDENTITY=owned-local`, NODE_ENV is test/development, and configured/request origins match a bare loopback origin. Production and nonlocal requests reject the fixture path. This is local contract proof, not managed Neon delivery or consent proof.

The hosted suite is opt-in: `corepack pnpm exec playwright test --config playwright.neon-auth.config.ts`. No target, branch, staging origin, recipient or Google account has been selected. It is NOT RUN. It requires all of:

- `NEON_AUTH_TEST_AUTHORIZED=yes` and `NEON_AUTH_TEST_ISOLATED=yes`, recording separate authorization.
- `NEON_AUTH_TEST_ORIGIN`, an isolated HTTPS app origin, and `NEON_AUTH_TEST_BRANCH`, its dedicated br-* Neon branch.
- `NEON_AUTH_TEST_PRODUCTION_ORIGIN`, the production alias, which cannot be the target.
- `NEON_AUTH_TEST_PROVIDER_ORIGIN` and `NEON_AUTH_TEST_PRODUCTION_PROVIDER_ORIGIN`, distinct HTTPS managed Auth origins.
- `NEON_AUTH_TEST_REDEMPTION_RECIPIENT` and `NEON_AUTH_TEST_EXPIRY_RECIPIENT`, distinct authorized mailboxes, each with a pending app invitation. `NEON_AUTH_TEST_INBOX_URL` and optional `NEON_AUTH_TEST_INBOX_TOKEN` configure an isolated HTTPS adapter. It must accept a non-logging POST `{recipient,purpose:"sign-in",since}` and return `{recipient,purpose:"sign-in",code,receivedAt,expiresAt}` for a fresh delivery only. The code is a six-digit string and times are ISO UTC. Never record recipients, codes, session state, screenshots, traces or request bodies. The UI verifies the code with the pinned SDK; link callbacks are a separate legacy contract.
- `NEON_AUTH_TEST_GOOGLE_EMAIL` and `NEON_AUTH_TEST_GOOGLE_STATE`, the authorized dedicated Google account and locally protected Playwright state file. The test must perform actual account selection and consent; it fails if no consent screen is presented.
- `NEON_AUTH_TEST_CODE_TTL_MS`, the isolated provider's configured sign-in code lifetime in milliseconds (1000 through 3600000). The expiry case waits this lifetime after obtaining the fresh code before attempting verification.

Hosted tracing/screenshots/video are disabled to avoid writing session material. Opt-in is not permission to provision, deploy, migrate shared data, or contact unapproved recipients. `corepack pnpm db:types` generates `lib/db/database.types.ts` offline from the authored schema in `lib/db/schema/`; it does not use hosted introspection. See [the development guide](../../docs/DEVELOPMENT.md) for the local verification sequence.
