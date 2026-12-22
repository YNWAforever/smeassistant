# MCP hosted acceptance — 2026-12-22

Read-only record. No secret, token, cookie or connection string is stored here.

## Targets

| Target | Alias | Deployment | Commit |
|---|---|---|---|
| Production | `https://smeassistant.vercel.app` | `https://smeassistant-5k8h1rjf8-ynwaforevers-projects.vercel.app` | `6ec5e2aff550b3131f5c139ac9a0161db2c9f766` |
| Staging | `https://smeassistant-prelaunch-staging.vercel.app` | `dpl_9A67akY2zXDnwLqz5mVKL8xwtufG` / `https://smeassistant-pvczsvvul-ynwaforevers-projects.vercel.app` | not re-read; the alias is behind Vercel SSO |

## Database

Read-only journal check on 2026-12-22:

- Production: Neon project `morning-hill-92255530`, branch `br-wandering-field-azdc91yj`, database `neondb`. Journal ends at row 29.
- Staging: Neon project `mute-glitter-27334486`, branch `br-super-heart-bif0q1jg`, database `neondb`. Journal ends at row 29.
- Row 28 `0028_mcp_server.sql` checksum `c526f2b77b92ee6ad368f4c1b27f27a4a057e331304ad8d51405e83f3e2b985c`.
- Row 29 `0029_mcp_connection_replaced.sql` checksum `c5fba7531e8eb2434210e7f5800293a4df622e6d197edc31846934d6058742c1`.

## Flag and public boundary

- Production Vercel listing shows `MCP_SERVER_ENABLED` = `true`.
- The same listing does not show `MCP_SERVER_ENABLED` on Preview.
- Production `GET /.well-known/oauth-authorization-server` and `GET /.well-known/oauth-protected-resource` returned 200.
- Production `GET /api/mcp` returned 405.
- Staging public requests returned 302 to Vercel SSO, so they do not prove the staging flag.

## Authenticated acceptance

Run on 2026-12-22, staging first, then production, against the UAT workspace.

- Temporary clients completed dynamic registration, PKCE consent, and token exchange.
- The five read-only tools returned structured results: `shop_summary`, `open_tasks`, `what_changed`, `weekly_brief`, `shop_facts`.
- Token refresh succeeded. After Settings > Connected AIs disconnect, the next MCP call returned 401 `invalid_token`.
- Activity showed `ai_connection.created`, grouped `ai_tool.read`, and `ai_connection.revoked`.
- Temporary client rows and staging fixture users created for the run were removed. Audit events were kept.
- Quiet-window limits stayed in force: no live email, live provider scan, paid inference, social publish, or live Stripe charge.

This record does not claim a third-party AI app (Claude or ChatGPT) completed its own hosted connector UI. The check used a temporary OAuth client against the deployed MCP endpoints.
