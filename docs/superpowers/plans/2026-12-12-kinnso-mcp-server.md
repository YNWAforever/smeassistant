# Kinnso MCP Server (read-only) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let members connect Kinnso to AI apps that support custom MCP connectors. Members sign in with OAuth, and five read-only tools answer questions about their shop.

**Architecture:**
- A stateless Streamable-HTTP MCP endpoint at `/api/mcp`. It is protected by a small OAuth 2.1 authorisation server inside Kinnso, with tokens stored hashed in Neon.
- Every tool call checks the member's accepted membership again, then maps an existing page read model to labelled facts: `getInsights`, `resultsNextStep`, `listActions`, `getHomeBrief`, the brand profile and audit events.
- Everything sits behind `MCP_SERVER_ENABLED`.

**Tech Stack:** Next.js 16 route handlers (Node runtime), TypeScript strict, Neon PostgreSQL via `lib/repositories`, `@modelcontextprotocol/sdk` (web-standard Streamable HTTP transport), Vitest, Playwright acceptance.

**Spec:** `docs/superpowers/specs/2026-12-12-kinnso-mcp-server-design.md`

## Global Constraints

- **Flag:** `MCP_SERVER_ENABLED` is on only for the exact string `"true"`. When off, every MCP and OAuth path returns 404 before auth, rate limiting or the database, and the Settings section is hidden.
- **Read-only:** no tool or route may write anything other than OAuth and connection records and audit events. MCP reads never touch `workspace_usage`.
- **Tokens:**
  - Opaque `randomBytes(32)` base64url values, stored only as SHA-256 hex. Never logged.
  - Auth code: single use, 60 s.
  - Access token: 1 h.
  - Refresh token: 30 days, rotated on every use. Reusing an already-used refresh token ends the connection with reason `refresh_reuse`.
- **PKCE:** `S256` only. A single scope, `kinnso.read`. Public clients only: `token_endpoint_auth_methods_supported: ["none"]`.
- **Redirect URIs:** `https:` or `http://localhost` / `http://127.0.0.1` (any port). Anything else is rejected at registration.
- **Rate limits:** `mcp_read` is 60 per hour per connection. `mcp_register` is 20 per hour per IP fingerprint.
- **Facts:** every returned fact has `source`, `observed_at` and `fact_type` (`Observed | Inference | Recommended | Attributed | Estimated | Unknown`).
- **Never returned:** reviewer names, review text, owner reply text, contact identifiers, emails, evidence images, signed URLs, tokens, or audit actor ids.
- **Copy:** every user-facing string is in a `lib/copy-*.ts` dictionary in `en`, `zh-HK` (Cantonese register in the workspace; approval is 確認) and `zh-TW`, with parity tests. No inline `isChinese ? … : …`.
- **Migration:** `neon/migrations/0028_mcp_server.sql`.
  - Additive and re-runnable (`IF NOT EXISTS`). Follows the 0024 pattern: RLS enabled, `REVOKE ALL … FROM PUBLIC`, grants to `sme_app_runtime`, and the `server_application` policy.
  - Every foreign key states `ON DELETE`.
  - Never edit an earlier migration. Verify with `corepack pnpm db:verify`. Nothing is applied remotely.
- **No crons:** `vercel.json` stays `{}`.
- **Tests:** no live AI apps and no paid providers.
- **Commit trailer:** `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- **Gate before every commit:** typecheck, lint, and the touched tests. The full gate runs at the end.

## Decisions this plan adds to the spec

- `mcp_connections.locale` (`en | zh-HK | zh-TW`) stores the consent page's locale. It is the default `language` for tools, because an MCP request has no Kinnso cookie.
- **Default location:**
  - A non-manager, or a manager with no location scope, gets the primary location.
  - A manager with a location scope gets the first location in their scope, in `ctx.locations` order.
- **Discovery URLs:** `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` are served by `next.config.ts` rewrites to `/api/mcp/well-known/{protected-resource,authorization-server}`, so no `app/.well-known` folder is needed. `proxy.ts` already skips paths containing a dot.

## Review Focus

1. **A member of two workspaces approves one.** That token must never return the other workspace's data, even when the member passes the other workspace's location slug. This is tested in Task 6.
2. **The same refresh token is sent twice at once,** for example by a retrying client. Exactly one exchange succeeds, and the second ends the connection. This is tested in Task 2 with two concurrent `refresh` calls.
3. **Authorize is called with a `redirect_uri` the client didn't register.** The error page renders in Kinnso and does not redirect to the unregistered URI, so Kinnso can't be used as an open redirect. This is tested in Task 4.
4. **The workspace has no scan yet.** Every tool returns a normal result saying there is no scan yet, with a link to start one, instead of a tool error. This is tested in Task 6 and Task 7.
5. **The flag is turned off while a connection exists.** Every MCP, OAuth and discovery path returns 404, and the Settings section disappears. Stored tokens stay inert and start working again only when the flag is turned back on. This is tested in Task 3 and Task 9.

---

### Task 1: Flag, migration and repository

**Files:**
- Create: `lib/mcp/flag.ts`, `neon/migrations/0028_mcp_server.sql`, `lib/db/schema/mcp.ts`, `lib/repositories/mcp.ts`
- Modify: `lib/db/schema/index.ts` (export `./mcp`), `lib/db/database.types.ts` (regenerate with `corepack pnpm db:types`)
- Test: `lib/mcp/flag.test.ts`, `lib/repositories/mcp.test.ts` (Docker-backed integration style, as for the other repositories)

**Interfaces:**
- Produces:
  - `MCP_FLAG_VARIABLE = "MCP_SERVER_ENABLED"`.
  - `mcpServerEnabled(env = process.env): boolean`.
  - `mcpRepository()` returning `McpRepository` with these methods:
    - `createClient(input: { clientName: string; redirectUris: string[]; registrationIpHash: string | null }): Promise<McpClient>`
    - `getClient(id: string): Promise<McpClient | null>`
    - `createConnection(input: { clientId: string; userId: string; workspaceId: string; locale: McpLocale }): Promise<McpConnection>`
    - `getConnection(id: string): Promise<McpConnection | null>`
    - `listConnections(workspaceId: string, userId: string | null): Promise<McpConnectionView[]>` (null = all members; for owners)
    - `endConnection(id: string, reason: "disconnected" | "membership_lost" | "refresh_reuse", by: "owner" | "member" | "system"): Promise<boolean>` (also deletes that connection's codes and tokens; false when already ended)
    - `touchConnection(id: string): Promise<void>` (sets `last_used_at` only when older than 60 s)
    - `insertCode(row: { codeHash: string; connectionId: string; redirectUri: string; codeChallenge: string; resource: string; expiresAt: Date }): Promise<void>`
    - `consumeCode(codeHash: string): Promise<McpCodeRow | null>` (atomic `UPDATE … SET used_at = now() WHERE used_at IS NULL AND expires_at > now() RETURNING *`)
    - `insertToken(row: { tokenHash: string; connectionId: string; kind: "access" | "refresh"; expiresAt: Date }): Promise<void>`
    - `findActiveToken(tokenHash: string, kind: "access" | "refresh"): Promise<McpTokenRow | null>` (joins an active connection)
    - `rotateRefresh(oldHash: string, newHash: string): Promise<"rotated" | "reused" | "missing">` (one statement: sets `revoked_at` and `replaced_by_hash` only where `revoked_at IS NULL`; "reused" when the row exists but was already revoked)
    - `revokeToken(tokenHash: string): Promise<void>`
    - `deleteExpired(): Promise<void>`
  - `McpLocale = "en" | "zh-HK" | "zh-TW"`.

- [ ] **Step 1:** Write `flag.test.ts`. `mcpServerEnabled({ MCP_SERVER_ENABLED: "true" })` is true. `"TRUE"`, `"1"`, `" true"` and unset are false. Run it and see it fail.
- [ ] **Step 2:** Implement `lib/mcp/flag.ts` (same shape as `lib/studio/flag.ts`). Run it and see it pass.
- [ ] **Step 3:** Write `0028_mcp_server.sql` with the four tables from spec §8, plus `mcp_connections.locale text NOT NULL CHECK (locale IN ('en','zh-HK','zh-TW'))`.
  - `mcp_connections.state` has `CHECK IN ('active','ended')`.
  - `ended_reason` has `CHECK IN ('disconnected','membership_lost','refresh_reuse')`.
  - `ended_by` has `CHECK IN ('owner','member','system')`.
  - `mcp_tokens.kind` has `CHECK IN ('access','refresh')`.
  - Indexes: `mcp_connections(workspace_id, state)` and `mcp_tokens(connection_id)`.
  - Add a header comment explaining the deletion graph, as 0024 does.
- [ ] **Step 4:** Run `corepack pnpm db:verify`. It should pass, with the catalog showing the new tables. Then run `corepack pnpm db:types` and add `lib/db/schema/mcp.ts` plus its export.
- [ ] **Step 5:** Write `lib/repositories/mcp.test.ts`. Run each case and see it fail:
  - `consumeCode` returns the row once, then null.
  - An expired code returns null.
  - `rotateRefresh` returns `"rotated"`, then `"reused"` for the same old hash.
  - `endConnection` deletes the connection's tokens, and `findActiveToken` returns null afterwards.
  - `listConnections(ws, null)` returns every member's connections, and `listConnections(ws, userId)` returns only that member's.
  - A deleted workspace cascades its connections.
- [ ] **Step 6:** Implement `lib/repositories/mcp.ts` with `getPool()` and parameterised SQL, following `lib/repositories/instagram-insights.ts`. Run the tests and see them pass.
- [ ] **Step 7:** Commit: `feat(mcp): flag, 0028 migration and repository`.

### Task 2: OAuth core (no HTTP)

**Files:**
- Create: `lib/mcp/oauth.ts`
- Test: `lib/mcp/oauth.test.ts` (the repository is faked in memory)

**Interfaces:**
- Consumes: `McpRepository` (Task 1).
- Produces:
  - `hashSecret(value: string): string` (sha256 hex)
  - `newSecret(): string`
  - `validateRedirectUris(uris: unknown): { ok: true; uris: string[] } | { ok: false; error: "invalid_redirect_uri" }` (1 to 5 URIs)
  - `verifyPkceS256(verifier: string, challenge: string): boolean` (base64url SHA-256, verifier 43–128 characters)
  - `issueCode(repo, input: { connectionId: string; redirectUri: string; codeChallenge: string; resource: string; now?: Date }): Promise<string>`
  - `exchangeCode(repo, input: { code: string; clientId: string; redirectUri: string; codeVerifier: string; resource?: string; now?: Date }): Promise<TokenResult | OAuthError>`
  - `refresh(repo, input: { refreshToken: string; clientId: string; now?: Date }): Promise<TokenResult | OAuthError>`
  - `TokenResult = { access_token: string; token_type: "Bearer"; expires_in: 3600; refresh_token: string; scope: "kinnso.read" }`
  - `OAuthError = { error: "invalid_grant" | "invalid_request" | "invalid_client"; error_description: string }`
  - `MCP_RESOURCE_PATH = "/api/mcp"`

- [ ] **Step 1:** Write the failing tests:
  - `validateRedirectUris`:
    - accepts `https://chat.example/cb`, `http://localhost:5555/cb` and `http://127.0.0.1/cb`;
    - rejects `http://evil.example/cb`, `javascript:alert(1)`, `[]`, and six URIs.
  - `verifyPkceS256`: the RFC 7636 Appendix B pair (`dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` → `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`) is true; a one-character change is false.
  - `exchangeCode`:
    - succeeds once, and the second use is `invalid_grant`;
    - a wrong verifier, a wrong `redirectUri`, a wrong client, or a code past 60 s are each `invalid_grant`;
    - success inserts one access token (1 h) and one refresh token (30 days).
  - `refresh`:
    - rotates, and the old token is then refused;
    - reusing the old token ends the connection with `refresh_reuse`;
    - **two concurrent `refresh` calls with the same token produce exactly one success and one `invalid_grant`, and the connection is ended** (Review Focus 2).
- [ ] **Step 2:** Run `corepack pnpm exec vitest run lib/mcp/oauth.test.ts`. Expected: FAIL, because `oauth.ts` doesn't exist yet.
- [ ] **Step 3:** Implement `lib/mcp/oauth.ts`. Use `node:crypto` (`randomBytes`, `createHash`, `timingSafeEqual` for the PKCE compare). The concurrency guarantee comes from `rotateRefresh` being a single conditional UPDATE. Call `repo.deleteExpired()` after each successful issue.
- [ ] **Step 4:** Run the test. Expected: PASS.
- [ ] **Step 5:** Commit: `feat(mcp): OAuth code, PKCE and token rotation`.

### Task 3: OAuth HTTP endpoints and discovery

**Files:**
- Create:
  - `app/api/mcp/well-known/protected-resource/route.ts`
  - `app/api/mcp/well-known/authorization-server/route.ts`
  - `app/api/mcp/oauth/register/route.ts`
  - `app/api/mcp/oauth/token/route.ts`
  - `app/api/mcp/oauth/revoke/route.ts`
- Modify:
  - `next.config.ts`: add `rewrites()` for both `/.well-known/oauth-*` paths
  - `lib/security/rate-limit.ts`: add scopes `mcp_register` (20/h) and `mcp_read` (60/h)
- Test: `route.test.ts` beside each route, and `tests/mcp-rewrites.test.ts` (asserts the rewrites in `next.config.ts`)

**Interfaces:**
- Consumes: Task 1 (`mcpServerEnabled`, `mcpRepository`); Task 2 (`validateRedirectUris`, `exchangeCode`, `refresh`, `hashSecret`, `MCP_RESOURCE_PATH`).
- Produces:
  - Discovery JSON with `issuer = APP_ORIGIN` and the endpoints:
    - `authorization_endpoint = ${APP_ORIGIN}/en/connect-ai`
    - `token_endpoint = ${APP_ORIGIN}/api/mcp/oauth/token`
    - `registration_endpoint = …/api/mcp/oauth/register`
    - `revocation_endpoint = …/api/mcp/oauth/revoke`
  - Protected resource metadata: `{ resource: `${APP_ORIGIN}/api/mcp`, authorization_servers: [APP_ORIGIN], scopes_supported: ["kinnso.read"] }`.

- [ ] **Step 1:** Write the failing route tests:
  - **Flag off:** every route returns 404, and neither the repository nor the limiter is called.
  - **Discovery:** returns the exact values above, with `code_challenge_methods_supported: ["S256"]`, `grant_types_supported: ["authorization_code","refresh_token"]` and `response_types_supported: ["code"]`.
  - **Register:**
    - an invalid redirect returns 400 `invalid_redirect_uri`;
    - a valid one returns 201 `{ client_id, client_name, redirect_uris, token_endpoint_auth_method: "none" }`;
    - over the limit returns 429.
  - **Token:**
    - `application/x-www-form-urlencoded`;
    - a bad grant returns 400 with an `OAuthError` body;
    - success returns 200 with `TokenResult` and `cache-control: no-store`.
  - **Revoke:** always returns 200 (RFC 7009).
  - **Rewrites test:** `next.config.ts` maps both `.well-known` paths.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement the routes:
  - `export const runtime = "nodejs"`.
  - Each route checks the flag first.
  - Register is rate-limited with `enforceRateLimit({ req, scope: "mcp_register" })`.
  - CORS: allow `*` on the discovery, register and token routes, since some browser-based clients need it.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): OAuth endpoints and discovery`.

### Task 4: Consent page and authorize

**Files:**
- Create:
  - `app/[locale]/connect-ai/page.tsx` (server component)
  - `components/mcp/consent-form.tsx` (client)
  - `app/api/mcp/oauth/authorize/route.ts`
  - `lib/copy-mcp.ts`
- Test: `app/api/mcp/oauth/authorize/route.test.ts`, `components/mcp/consent-form.test.tsx`, `lib/copy-mcp.test.ts` (parity)

**Interfaces:**
- Consumes:
  - `requireUser(locale, returnTo)`, `listMemberships(userId)` from `lib/auth.ts`;
  - Task 1 repository;
  - Task 2 `issueCode` and `validateRedirectUris`.
- Produces:
  - `mcpCopy: Record<PrototypeLocale, McpCopy>`, covering the consent page, the Connected AIs section (Task 9) and the tool texts (Tasks 6–7).
  - Authorize body (form POST): `client_id, redirect_uri, state, code_challenge, code_challenge_method, resource, workspace_id, decision: "allow" | "cancel"`.

- [ ] **Step 1:** Write the failing tests:
  - **Page (GET query):** validates `client_id`, `redirect_uri` ∈ the client's registered URIs, `response_type=code`, `code_challenge_method=S256`, and that `scope` is absent or equals `kinnso.read`.
  - **Bad `client_id` or unregistered `redirect_uri`:** renders the Kinnso error state with **no redirect** (Review Focus 3). Assert there is no `redirect()` call and no `Location` header.
  - **Form:**
    - lists only accepted memberships;
    - shows the client name with the "unverified" note;
    - shows the can-read and can-never lists from `mcpCopy`;
    - shows the note that whatever the app reads is then covered by that AI company's own terms.
  - **Authorize route:**
    - `cancel` → 303 to `redirect_uri?error=access_denied&state=…`;
    - `allow` with a workspace the user isn't an accepted member of → 403;
    - `allow` → creates the connection (locale = page locale) and records `ai_connection.created`, then returns 303 to `redirect_uri?code=…&state=…`;
    - the route re-validates every query field, never trusting the page.
  - **Copy parity:** identical key sets in `en`, `zh-HK` and `zh-TW`, with no empty strings.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement:
  - The page calls `requireUser(locale, currentUrl)`, which keeps the normal email-link sign-in and its return.
  - The copy goes in `lib/copy-mcp.ts`. The zh-HK workspace copy is in Cantonese (e.g. 「呢個 AI 可以睇到」).
  - Add `ai_connection.created`, `ai_connection.revoked` and `ai_tool.read` to `AUDIT_EVENTS` (`lib/workspace/audit.ts`) and to `AUDIT_EVENT_LABELS` (`lib/workspace/audit-labels.ts`) in all locales.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): consent page and authorize`.

### Task 5: Bearer check, membership re-check and read records

**Files:**
- Create: `lib/mcp/authorize.ts`
- Modify: `lib/auth.ts` (export `membershipForUser`)
- Test: `lib/mcp/authorize.test.ts`

**Interfaces:**
- Consumes: Task 1 repository; Task 2 `hashSecret`; `consumeRateLimit({ client: defaultRateLimitClient(), bucketKey: rateLimitBucketKey("mcp_read", connection.id), ...RATE_LIMITS.mcp_read })` (`lib/security/rate-limit.ts`); `recordNeonEvent`.
- Produces:
  - `membershipForUser(userId: string, workspaceId: string): Promise<Membership | null>`, added to `lib/auth.ts`. It reuses `loadAcceptedMembership` and `authorizeWorkspace`, member-only, as `decideMembership` does.
  - `authorizeMcpRequest(req: Request): Promise<McpAuth>`.
  - `McpAuth = { ok: true; connection: McpConnection; membership: Membership; locale: McpLocale } | { ok: false; status: 401 | 403 | 404 | 429; code: "invalid_token" | "membership_ended" | "not_found" | "rate_limited"; retryAfterSeconds?: number }`.
  - `recordToolRead(connection: McpConnection, tool: McpToolName, locationId: string | null): Promise<void>`.

- [ ] **Step 1:** Write the failing tests:
  - Flag off → 404.
  - Missing, invalid, expired or revoked bearer → 401 `invalid_token`.
  - Membership gone → 403 `membership_ended`. The connection is ended with `membership_lost` by `system`, and `ai_connection.revoked` is recorded once.
  - A viewer membership → ok.
  - Over 60 calls → 429 with `retryAfterSeconds`.
  - `recordToolRead`:
    - writes at most one `ai_tool.read` per connection per clock hour;
    - its payload accumulates the tool names and location ids (as payload `tools` and `locations` arrays);
    - calls `touchConnection`.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement. The per-hour grouping uses a dedupe check, "an `ai_tool.read` row for this connection already exists with `created_at >= date_trunc('hour', now())`". When one exists, update its payload; otherwise insert. Add a repository method `upsertHourlyRead(...)` for this, and extend Task 1's repository and its test in this task.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): bearer check and membership re-check`.

### Task 6: Fact model and tools `shop_summary`, `open_tasks`, `what_changed`

**Files:**
- Create: `lib/mcp/facts.ts`, `lib/mcp/scope.ts`, `lib/mcp/tools/shop-summary.ts`, `lib/mcp/tools/open-tasks.ts`, `lib/mcp/tools/what-changed.ts`
- Test: `lib/mcp/tools/tools-a.test.ts`, `lib/mcp/facts.test.ts`

**Interfaces:**
- Consumes:
  - Task 5 `McpAuth` (ok branch);
  - `loadWorkspaceContext(membership)` (`lib/workspace/queries.ts`);
  - `getInsights`, `listActions` (`lib/workspace/queries-pages.ts`);
  - `resultsNextStep` (`lib/workspace/results-next-step.ts`);
  - `googleConnectedNow` (`lib/workspace/queries-pages.ts`).
- Produces:
  - `McpFact = { label: string; value: string; source: string; observed_at: string | null; fact_type: FactType; limitation?: string; untrusted_text?: true }`
  - `McpToolResult = { facts: McpFact[]; links: { label: string; href: string }[]; demo?: true; note?: string }`
  - `McpToolName = "shop_summary" | "open_tasks" | "what_changed" | "weekly_brief" | "shop_facts"`
  - `McpToolInput = { location?: string; language?: McpLocale }`
  - `resolveToolScope(auth, input): Promise<{ ok: true; ctx: WorkspaceContext; location: LocationSummary; locale: McpLocale } | { ok: false; code: "location_not_in_scope" }>` (default location per "Decisions"; an unknown slug or a slug from another workspace is `location_not_in_scope`)
  - `assertNoPrivateFields(result: McpToolResult): void` (throws when a fact contains an email pattern, a phone pattern, or a string from a supplied deny list; used by tests)
  - Each tool: `(auth, input) => Promise<McpToolResult | { error: string }>`, named `shopSummary`, `openTasks`, `whatChanged`.
  - Links are absolute: `${APP_ORIGIN}/{locale}/owner/{slug}/…?location={slug}`.

- [ ] **Step 1:** Write the failing tests. Mock the page readers with fixtures shaped like the existing ones in `lib/workspace/queries-pages.test.ts`.
  - **`shop_summary`:**
    - scan date and age;
    - `coverage` fact with value `"25%"`, type `Observed`, source `"Kinnso scan"`;
    - a withheld score is reported as `Unknown` with the reason;
    - each `resultsNextStep` gap appears as a fact with its fix text from `resultsNextCopy`.
  - **`open_tasks`:**
    - at most 10;
    - same order as `listActions`;
    - each has title, priority, display state, effort and missing-input names;
    - no `provided_inputs` values ever appear.
  - **`what_changed`:**
    - not comparable → one `Unknown` fact with the reason;
    - comparable → resolved, regressed and decayed counts, with deltas only for modules in `intersection_modules`;
    - measurements are labelled `Attributed` or `Observed`;
    - the word "caused" never appears.
  - **No scan** → each tool returns `note` "no scan yet" plus a link to start a scan (Review Focus 4).
  - **Other-workspace location slug** → `location_not_in_scope` (Review Focus 1). An out-of-scope manager → `location_not_in_scope`. A viewer → ok.
  - **Private-field guard:** a fixture containing the reviewer name `"Chan Tai Man"`, the review text `"Slow service"`, `"+852 2345 6789"` and `"owner@example.com"` → `assertNoPrivateFields` passes on all three tool outputs.
  - **Demo workspace** (`is_demo`) → `demo: true`.
  - **Language:** `language: "zh-TW"` → labels come from the zh-TW copy.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement the tools as mappers over the page models. Put all labels in `lib/copy-mcp.ts` (all three locales). Any competitor name or AEO query text gets `untrusted_text: true`.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): shop summary, open tasks and what changed tools`.

### Task 7: Tools `weekly_brief`, `shop_facts`

**Files:**
- Create: `lib/mcp/tools/weekly-brief.ts`, `lib/mcp/tools/shop-facts.ts`
- Test: `lib/mcp/tools/tools-b.test.ts`

**Interfaces:**
- Consumes: Task 6 (`resolveToolScope`, `McpToolResult`, `assertNoPrivateFields`); `getHomeBrief`; `getActivity(ctx, { limit })`, filtered to the last 7 days; `getBrand` (`lib/workspace/brand.ts`).
- Produces: `weeklyBrief(auth, input)` and `shopFacts(auth, input)`, with the same result shape.

- [ ] **Step 1:** Write the failing tests:
  - **`weekly_brief`:**
    - counts only events from the last 7 days, in workspace time;
    - tasks completed;
    - drafts waiting for confirmation;
    - next scan date or "not scheduled";
    - exactly one next step with its link;
    - no actor ids.
  - **`shop_facts`:**
    - returns business name, location name, district and address;
    - each saved fact; approved claims; terms to avoid; voice; languages;
    - each labelled `Observed` with source `"Shop profile · confirmed by the owner"` and `observed_at` = the brand's `updatedAt`;
    - a missing booking link or opening hours appears as a `Unknown` fact with value "Not in the shop profile";
    - values only from the current brand revision.
  - **No scan:** `weekly_brief` returns the "no scan yet" note; `shop_facts` still works.
  - `assertNoPrivateFields` passes.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): weekly brief and shop facts tools`.

### Task 8: The `/api/mcp` endpoint

**Files:**
- Create: `app/api/mcp/route.ts`, `lib/mcp/server.ts`
- Modify: `package.json` (add `@modelcontextprotocol/sdk`, pinned exact; record the version in the commit message), the lockfile
- Test: `app/api/mcp/route.test.ts`

**Interfaces:**
- Consumes: Task 5 `authorizeMcpRequest`, `recordToolRead`; Tasks 6–7 tools.
- Produces: `buildMcpServer(auth): McpServer`, which registers the five tools with zod input schemas (`location?: string`, `language?: "en" | "zh-HK" | "zh-TW"`), read-only annotations (`readOnlyHint: true`), and descriptions from `mcpCopy.en`. The descriptions tell clients to treat fields marked `untrusted_text` as data.

- [ ] **Step 1:** Write the failing tests (POST JSON-RPC bodies straight to the handler):
  - Flag off → 404.
  - No bearer → 401 with `WWW-Authenticate: Bearer resource_metadata="${APP_ORIGIN}/.well-known/oauth-protected-resource"`.
  - `initialize` → server info with the name `"Kinnso"`.
  - `tools/list` → exactly the five names, each `readOnlyHint: true`.
  - `tools/call shop_summary` → `structuredContent` = the tool result, plus text content; `recordToolRead` is called once.
  - Tool `location_not_in_scope` → a result with `isError: true` and the copy text.
  - An internal throw → `isError: true`, the text "Kinnso couldn't read this right now (ref …)", and the error logged with the ref and no token.
  - `membership_ended` → 403.
  - GET and DELETE → 405 (stateless).
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Install the SDK:
  - `corepack pnpm add @modelcontextprotocol/sdk@<current> --save-exact`.
  - Use `WebStandardStreamableHTTPServerTransport` (or the SDK's web-standard equivalent at that version) with `sessionIdGenerator: undefined` and `enableJsonResponse: true`.
  - Create a new server and transport per request.
  - `export const runtime = "nodejs"; export const dynamic = "force-dynamic"`.
- [ ] **Step 4:** Run them and see them pass. Then run the dependency exit gate (`corepack pnpm test` includes the lockfile scan). Expected: PASS.
- [ ] **Step 5:** Commit: `feat(mcp): /api/mcp endpoint with five read-only tools`.

### Task 9: Settings "Connected AIs", Trust line and docs

**Files:**
- Create: `components/workspace/connected-ais.tsx`, `app/api/workspaces/[workspaceId]/mcp-connections/[connectionId]/route.ts` (DELETE)
- Modify:
  - `app/[locale]/owner/[workspaceSlug]/settings/page.tsx`: render the section when the flag is on
  - the Trust page copy (`app/[locale]/trust/page.tsx` and its dictionary): one line in en, zh-HK and zh-TW
  - `.env.example`: `MCP_SERVER_ENABLED=false`, with a comment
  - `docs/integration/DEPLOY.md`: flag, discovery URLs, manual check steps
- Test: `components/workspace/connected-ais.test.tsx`, `app/api/workspaces/[workspaceId]/mcp-connections/[connectionId]/route.test.ts`

**Interfaces:**
- Consumes: Task 1 `listConnections` and `endConnection`; `authorizeWorkspaceRequest`; `mcpCopy`.
- Produces: DELETE responses:
  - 200 `{ ok: true }`;
  - 404 when flag off or unknown;
  - 403 when a non-owner targets another member's connection.

- [ ] **Step 1:** Write the failing tests:
  - **Section, member:** lists own connections (app name, workspace, connected date, last read) with **Disconnect**.
  - **Section, owner:** additionally lists other members' connections with the member's name.
  - **Section, flag off:** the section isn't rendered (Review Focus 5).
  - **Route:**
    - owner disconnecting any connection in the workspace → 200, `ended_by: "owner"`;
    - member disconnecting their own → 200, `ended_by: "member"`;
    - viewer targeting another member's → 403;
    - a connection from another workspace → 404;
    - `ai_connection.revoked` is recorded.
  - **Copy:** parity holds with the new keys.
- [ ] **Step 2:** Run them and see them fail.
- [ ] **Step 3:** Implement. After Disconnect the list refreshes, and a toast shows the copy "Disconnected. {app} can no longer read your shop." in all three locales.
- [ ] **Step 4:** Run them and see them pass.
- [ ] **Step 5:** Commit: `feat(mcp): Connected AIs in Settings, Trust line and deploy notes`.

### Task 10: Acceptance test and full gate

**Files:**
- Create: `e2e/acceptance/mcp-server.spec.ts`
- Modify: the acceptance stack env (where `CONVERSATION_STUDIO_ENABLED` is set for its project), to add `MCP_SERVER_ENABLED=true`

**Interfaces:**
- Consumes: everything above; the acceptance stack's fixture sign-in and seeded workspace.

- [ ] **Step 1:** Write the spec:
  1. Fetch both discovery documents.
  2. Register a client with `http://127.0.0.1:<port>/cb`.
  3. Open `/en/connect-ai?...` in the browser with the fixture sign-in, pick the seeded workspace, and click **Allow**. Capture the code from the redirect.
  4. Exchange the code with the PKCE verifier.
  5. Call `tools/list` and all five tools through the SDK client (`Client` + `StreamableHTTPClientTransport` with the bearer header). Assert each returns facts with `source`, `observed_at` and `fact_type`.
  6. Refresh the token once.
  7. Open Settings, click **Disconnect**, and assert the next tool call gets 401.
- [ ] **Step 2:** Run `corepack pnpm e2e --grep "mcp"` on the acceptance stack. Expected: PASS.
- [ ] **Step 3:** Run the full gate:
  - `corepack pnpm typecheck && corepack pnpm lint && corepack pnpm test && corepack pnpm build && corepack pnpm test:js-budget && corepack pnpm db:verify`.
  - Expected: PASS. Server-only code must add no first-load JS to workspace routes beyond the Connected AIs section.
- [ ] **Step 4:** Commit: `test(mcp): end-to-end OAuth and tool acceptance`.
