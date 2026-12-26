/** Single inventory of server-side secrets planted in the production build. */
export const SENTINEL_BUILDERS = {
  BLOB_READ_WRITE_TOKEN: (uuid) => `vercel_blob_rw_fixture_${uuid}`,
  VERCEL_OIDC_TOKEN: (uuid) => `oidc-secret-${uuid}`,
  FIRECRAWL_API_KEY: (uuid) => `firecrawl-secret-${uuid}`,
  DATAFORSEO_LOGIN: (uuid) => `dataforseo-login-${uuid}`,
  DATAFORSEO_PASSWORD: (uuid) => `dataforseo-secret-${uuid}`,
  SERPAPI_API_KEY: (uuid) => `serpapi-secret-${uuid}`,
  SERPAPI_KEY: (uuid) => `serpapi-legacy-secret-${uuid}`,
  SERPAPI_API_KEY_FALLBACK: (uuid) => `serpapi-fallback-secret-${uuid}`,
  RAPIDAPI_INSTAGRAM_KEY: (uuid) => `rapidapi-instagram-secret-${uuid}`,
  GOOGLE_PLACES_KEY: (uuid) => `google-places-secret-${uuid}`,
  GOOGLE_OAUTH_CLIENT_SECRET: (uuid) => `google-oauth-secret-${uuid}`,
  INSTAGRAM_APP_SECRET: (uuid) => `instagram-app-secret-${uuid}`,
  OPENCODE_API_KEY: (uuid) => `opencode-api-key-${uuid}`,
  STUDIO_PREVIEW_OPENCODE_KEY_SLOT: (uuid) => `preview-slot-${uuid}`,
  STUDIO_PREVIEW_OPENCODE_STANDBY_API_KEY: (uuid) => `preview-standby-${uuid}`,
  KINNSO_SME_BRIDGE_SECRET: (uuid) => `bridge-secret-${uuid}`,
  LLM_API_KEY: (uuid) => `llm-api-key-${uuid}`,
  OPENROUTER_KEY: (uuid) => `openrouter-key-${uuid}`,
  // Must decode to at least 32 bytes or token-crypto throws during the build.
  OAUTH_TOKEN_ENCRYPTION_KEY: (uuid) => Buffer.from(`oauth-encryption-sentinel-${uuid}`).toString("base64"),
  DATABASE_URL: (uuid) => `postgresql://fixture:db-sentinel-${uuid}@127.0.0.1:1/secret_boundary`,
  DATABASE_URL_UNPOOLED: (uuid) => `postgresql://fixture:direct-db-sentinel-${uuid}@127.0.0.1:1/secret_boundary`,
  PILOT_AI_SESSION_DATABASE_URL: (uuid) => `postgresql://pilot:${uuid}@127.0.0.1:1/pilot_secret_boundary`,
  PREVIEW_DATABASE_URL: (uuid) => `postgresql://preview:${uuid}@127.0.0.1:1/preview_secret_boundary`,
  PRODUCTION_DATABASE_URL: (uuid) => `postgresql://production:${uuid}@127.0.0.1:1/production_secret_boundary`,
  NEON_AUTH_COOKIE_SECRET: (uuid) => `auth-cookie-secret-${uuid}`,
  SME_TEST_IDENTITY_SECRET: (uuid) => `owned-fixture-relay-secret-${uuid}`,
  RATE_LIMIT_SECRET: (uuid) => `rate-limit-secret-${uuid}`,
  WORKSPACE_COMPLETION_SECRET: (uuid) => `workspace-completion-secret-${uuid}`,
  STRIPE_SECRET_KEY: (uuid) => `stripe-secret-${uuid}`,
  STRIPE_WEBHOOK_SECRET: (uuid) => `stripe-webhook-secret-${uuid}`,
  RESEND_API_KEY: (uuid) => `resend-secret-${uuid}`,
  OPENROUTER_API_KEY: (uuid) => `openrouter-secret-${uuid}`,
  REPORT_ACCESS_TOKEN_SECRET: (uuid) => `report-access-token-${uuid}`,
  CRON_SECRET: (uuid) => `cron-secret-${uuid}`,
  MAIL_UNSUBSCRIBE_SECRET: (uuid) => `mail-unsubscribe-secret-${uuid}`,
  STUDIO_HEALTH_TOKEN: (uuid) => `studio-health-token-${uuid}`,
  POSTHOG_KEY: (uuid) => `posthog-key-${uuid}`,
};

export const SENTINEL_NAMES = Object.freeze(Object.keys(SENTINEL_BUILDERS));

export function createSentinels(uuid) {
  return Object.fromEntries(Object.entries(SENTINEL_BUILDERS).map(([name, build]) => [name, build(uuid())]));
}
