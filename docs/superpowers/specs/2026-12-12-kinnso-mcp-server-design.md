# Kinnso MCP server (read-only) — design

Date: 2026-12-12 · Status: draft for review · Owner: Willy Lai

## 1. Why

A selling point of Kinnso OS is that it works with the AI the owner already uses. The long-term aim runs in both directions:

1. **Kinnso as an MCP server:** other AI apps (ChatGPT, Claude, Gemini, Grok and similar) can read the owner's Kinnso data.
2. **Kinnso as an MCP client:** inside Kinnso, the owner can use approved outside skills.

That is too much for one change, so it is split into three projects, each with its own spec, plan and build:

| Stage | Project | Status |
|---|---|---|
| 1 | **Read-only MCP server** (this spec) | Designing |
| 2 | Draft intake from outside AIs. An outside AI creates a labelled draft, which the owner confirms in Kinnso. | Later |
| 3 | Skill shelf. Kinnso calls approved outside skills (image generation, live search, Google tools). | Later |

Ideas that need no new links ("Plan my week", a monthly results letter, answers to customer questions) can run in parallel. They are not part of this spec.

**Success for stage 1:**
- An owner, manager or viewer connects Kinnso to an AI app that supports custom MCP connectors, using the normal Kinnso sign-in.
- They ask about their shop and get answers that match Kinnso's own screens, each with source, date and fact type.
- They can disconnect at any time from Settings.

## 2. Scope

**In scope**
- A remote MCP endpoint `/api/mcp` (Streamable HTTP, stateless) with five read-only tools (§5).
- An OAuth 2.1 authorisation server inside Kinnso for MCP clients (§4):
  - discovery metadata;
  - dynamic client registration;
  - authorisation-code flow with PKCE, and a consent page;
  - token issue, refresh and revoke.
- A "Connected AIs" section in Settings, with Disconnect (§6).
- Audit events and Activity rows (§7).
- One additive Neon migration (§8).
- The flag `MCP_SERVER_ENABLED`, off by default (§9).

**Out of scope (stage 1)**
- Any write through MCP: no drafts, confirmations, copies, exports, scans, profile or settings changes, and no member invites.
- Kinnso calling outside agents (stage 3).
- Staff or operator access over MCP. Staff sessions are not accepted.
- Raw review text, reviewer names, contact details or evidence images.
- Billing or usage changes. MCP reads never count as deliveries.

## 3. Guardrails that apply (CLAUDE.md §0, unchanged)

- **Evidence before score (1):** every returned fact carries `source`, `observed_at` and `fact_type`, plus a plain limitation where one applies.
- **Unavailable ≠ zero (2):** coverage gaps are reported as gaps, and a withheld score is reported with its reason.
- **Comparable before change (3):** `what_changed` uses `scan_diffs` and the same comparability rule as Results.
- **Six fact types (4):** `Observed | Inference | Recommended | Attributed | Estimated | Unknown`. Revenue and bookings stay Unknown.
- **Owner approval and never auto-publish (5, 6):** MCP cannot reach the draft, approval or delivery paths.
- **Server-enforced scope (9):** every call re-checks membership, role and location scope, and fails closed.
- **Append-only accountability (10):** connections, revocations and reads emit audit events.
- **Locale ≠ market (11):** `language` changes only the wording of answers.
- **Demo data stays on demo surfaces (12):** an `is_demo` workspace returns its fixed demo data, labelled demo.
- **Owner-confirmed facts only (14):** `shop_facts` returns only the current saved brand revision.

## 4. Sign-in (OAuth 2.1 for MCP clients)

This follows the MCP authorization specification (2025-06-18 revision). It uses OAuth 2.1, protected resource metadata (RFC 9728), authorisation server metadata (RFC 8414), dynamic client registration (RFC 7591), PKCE with S256, and resource indicators (RFC 8707).

**Endpoints** (all return 404 when the flag is off):

| Path | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource` | Names `/api/mcp` as the resource and Kinnso as its authorisation server. |
| `GET /.well-known/oauth-authorization-server` | Issuer, endpoints, `S256` only, grant types `authorization_code` and `refresh_token`, `token_endpoint_auth_methods_supported: ["none"]` (public clients). |
| `POST /api/mcp/oauth/register` | Dynamic client registration. Stores the client name and redirect URIs. Redirect URIs must be `https`, or `http://localhost`/`127.0.0.1` for desktop clients. Rate-limited per IP. |
| `GET /{locale}/connect-ai` | The consent page (§4.1). |
| `POST /api/mcp/oauth/authorize` | Completes consent and redirects with a one-time code. |
| `POST /api/mcp/oauth/token` | Exchanges a code (with its PKCE verifier) or a refresh token for an access token. |
| `POST /api/mcp/oauth/revoke` | Revokes a token (RFC 7009). |

### 4.1 Consent page

1. If the person isn't signed in, they go through the normal email-link sign-in, and then come back to this page.
2. The page shows:
   - the client's registered name, with "registered by the app itself, not verified by Kinnso";
   - a workspace picker listing accepted memberships only (one workspace per connection);
   - a plain list of what the app can read: shop summary, tasks, changes since the last scan, weekly brief, and confirmed shop details;
   - what it can never do: post, confirm, copy, change settings or start scans;
   - a note that what the app reads is then covered by that AI company's own terms.
3. The buttons are **Allow** and **Cancel**. Cancel redirects with `access_denied`.
4. The page is in en, zh-HK (Cantonese for the workspace) and zh-TW, with all strings in a `lib/copy-*.ts` dictionary and parity tests.

### 4.2 Codes and tokens

- **Authorisation code:** single use, valid for 60 seconds, and bound to the client, the redirect URI, the PKCE challenge, the resource, the user and the workspace.
- **Access token:** opaque, valid for 1 hour, with audience `/api/mcp`.
- **Refresh token:** valid for 30 days and replaced on every use. Reusing an already-used refresh token revokes the whole connection.
- **Storage:** codes and tokens are kept only as SHA-256 hashes. Plain values are never logged.
- **Scope:** a single scope, `kinnso.read`. The token carries no role; the role is read fresh on every call (§5.2).

## 5. The MCP endpoint and tools

`POST /api/mcp` uses Streamable HTTP in stateless mode, with no server-side session, so it runs as a normal Vercel function. It requires `Authorization: Bearer <access token>`.

When the token is missing or invalid, the response is 401 with a `WWW-Authenticate` header pointing to the protected resource metadata, so clients can start sign-in.

### 5.1 Tools

Every tool takes two optional inputs:
- `location`: a location slug. It defaults to the member's default location.
- `language`: `en`, `zh-HK` or `zh-TW`. It defaults to the member's Kinnso language.

Every tool returns structured content and a short text version. Each fact is `{ label, value, source, observed_at, fact_type, limitation? }`. Every tool also returns `links` to the matching Kinnso pages.

| Tool | Reuses | Returns |
|---|---|---|
| `shop_summary` | `getInsights` + `resultsNextStep`, integrations | Last scan date and age, and whether it may be out of date. Coverage %, score or the reason it is withheld. Sources not checked, each with its fix. Google and Instagram connection state. |
| `open_tasks` | `listActions` | Up to 10 open tasks in Kinnso's order: title, priority, priority reasons, display state, effort, missing inputs (names only), and the task link. |
| `what_changed` | `getInsights` (`scan_diffs`) and `action_measurements` | When comparable: resolved, regressed and decayed findings, and metric deltas only for modules in the intersection. When not comparable: the reason. Measurements are labelled `Attributed` or `Observed`, never caused. |
| `weekly_brief` | `getHomeBrief` and audit events for the last 7 days | Tasks completed, drafts waiting for confirmation, next scan date, and one next step with its link. |
| `shop_facts` | The current brand revision and locations | Business name, locations (name, district, address), saved facts (for example hours and the booking link), approved claims, terms to avoid, voice and languages. Each is labelled `Observed`, with source "Shop profile · confirmed by the owner" and the revision's saved date. Missing facts are listed as missing. |

**Excluded from every tool:**
- reviewer names, review text and owner reply text;
- contact identifiers and emails;
- evidence images and signed URLs;
- tokens, internal ids beyond what the links need, and audit actor ids.

A test asserts this (§10).

**Untrusted text:** text that came from public pages, such as a competitor name or an AEO query, is returned in a field marked `untrusted_text: true`. The tool description tells clients to treat it as data.

### 5.2 Authorisation on every call

1. Hash the bearer token and look up an unexpired, unrevoked access token whose connection is active.
2. Load the user's accepted `workspace_members` row for the connection's workspace through the existing `authorizeWorkspace`. If there is none (removed, pending, or workspace deleted), refuse the call, mark the connection `ended` with reason `membership_lost`, and record an audit event.
3. Apply role and `location_scope` exactly as the pages do. Any role may read. A manager asking for a location outside their scope gets `location_not_in_scope`, with no data.
4. Rate limit each connection with the existing `consume_rate_limit`. The bucket is `mcp_read`, 60 calls per hour. Over the limit, the call returns HTTP 429 with a `Retry-After` header.

### 5.3 Errors

| Case | Response |
|---|---|
| Token missing, invalid, expired or revoked | 401 with `WWW-Authenticate` |
| Membership lost | 403 `membership_ended`; the connection is ended |
| Location out of scope or unknown | Tool error `location_not_in_scope` |
| No scan yet | A normal result that says "no scan yet", with a link to start one |
| Over the rate limit | 429 with a `Retry-After` header |
| Flag off | 404 for every MCP and OAuth path |
| Internal failure | Tool error "Kinnso couldn't read this right now" with a reference id; details are logged server-side only |

## 6. Settings: Connected AIs

A new section in Settings (the account menu) is visible to every member. It lists the member's own connections:
- app name;
- workspace;
- connected date;
- last read;
- **Disconnect**.

Owners also see every member's connections for their workspace, with the member's name, and can disconnect any of them.

Disconnecting deletes that connection's tokens at once. Pending codes stop working.

## 7. Records

Audit events go through `recordNeonEvent` (`lib/workspace/audit.ts`), are append-only, and are shown in Activity:
- `ai_connection.created`: client name and workspace.
- `ai_connection.revoked`: `by: owner | member | system`, plus a reason (`disconnected`, `membership_lost`, `refresh_reuse`).
- `ai_tool.read`: grouped as one row per connection per hour, with the tool names and locations read in that hour. It is shown in Activity as "{app} read your shop summary and tasks".

`last_used_at` on the connection is updated at most once per minute.

## 8. Data (Neon migration `0025_mcp_server.sql`)

Additive only. It follows the repo's migration rules: re-runnable, ownership and grants as in earlier migrations, and an explicit `on delete` on every foreign key. It is verified with `db:verify` and applied by hand later. Nothing is applied by this project's build steps.

- `mcp_clients`
  - `id`, `client_name`, `redirect_uris text[]`, `created_at`, `last_used_at`
  - `registration_ip_hash`
- `mcp_connections`
  - `id`, `client_id → mcp_clients on delete cascade`, `user_id`, `workspace_id → workspaces on delete cascade`
  - `scope`, `state` (`active | ended`), `ended_reason`, `ended_by`
  - `created_at`, `last_used_at`
- `mcp_auth_codes`
  - `code_hash` (primary key), `connection_id → mcp_connections on delete cascade`
  - `redirect_uri`, `code_challenge`, `resource`
  - `expires_at`, `used_at`
- `mcp_tokens`
  - `token_hash` (primary key), `connection_id → mcp_connections on delete cascade`
  - `kind` (`access | refresh`), `expires_at`, `revoked_at`
  - `replaced_by_hash`

Expired codes and tokens are removed by an opportunistic cleanup on token issue. No cron is added (`vercel.json` stays `{}`).

## 9. Configuration

- `MCP_SERVER_ENABLED`: `"true"` turns on every endpoint, the consent page and the Settings section. Unset or anything else means 404 and a hidden section.
- Nothing else is new. Tokens are opaque random values, so no signing key is needed. The issuer is `APP_ORIGIN`.
- New dependency: the official MCP TypeScript SDK (`@modelcontextprotocol/sdk`), pinned. The exit-gate dependency scan must still pass.

## 10. Testing

No live AI apps and no paid providers are used.

- **OAuth unit and route tests:**
  - discovery documents;
  - registration validation (https or loopback redirects only);
  - PKCE S256 required, with a wrong verifier rejected;
  - code single use, expiry, and binding to the client and redirect;
  - refresh rotation, and reuse revoking the connection;
  - revoke;
  - the flag off returning 404.
- **Authorisation tests:** for each tool:
  - owner, manager in scope and viewer succeed;
  - manager out of scope gets `location_not_in_scope`;
  - removed member and deleted workspace get `membership_ended`, and the connection is ended;
  - one workspace's token never returns another workspace's data.
- **Output tests:**
  - every fact has `source`, `observed_at` and `fact_type`;
  - a fixture containing reviewer names, review text and contact details fails the test if any of them appear;
  - the tools match the page models (same coverage, same task order);
  - en, zh-HK and zh-TW strings are in parity;
  - demo workspaces are labelled demo.
- **Acceptance test:** a scripted MCP client on the local test stack:
  - registers;
  - goes through the OAuth flow with fixture sign-in;
  - calls all five tools;
  - disconnects in Settings and is refused afterwards.
- **Manual check:** one real AI app that supports custom MCP connectors, on the UAT workspace, read-only.

## 11. Risks and open questions

- **Client support varies.** Consumer apps differ in which MCP sign-in revisions they support, and Grok and Gemini support may be API- or plan-specific. The acceptance test proves the standard. The manual check records which apps work.
- **Data leaves Kinnso by design.** Anything a tool returns is under the AI company's terms. This is mitigated by the consent wording, the exclusion list in §5.1 and the per-connection Disconnect. The Trust page needs a matching line (en, zh-HK, zh-TW).
- **Registration abuse.** Anyone can register a client. Registration is rate-limited, client names are shown as unverified, and nothing works without a member's consent.
- **Open for Willy:** whether owners should be able to turn off AI connections for their whole workspace (a workspace setting). Recommended for stage 2; not in this spec.
