import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { LocalBlobConfig } from "./blob-server";

export function assertLocalOrigin(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || !url.port || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error("Acceptance requires a bare loopback HTTP origin with an explicit port");
  return url.origin;
}
export function isolatedEnv(input: { app: string; api: string; llm: string; databaseUrl: string; identitySecret: string; blob?: LocalBlobConfig }): NodeJS.ProcessEnv {
  for (const url of [input.app, input.api, input.llm]) assertLocalOrigin(url);
  if (input.blob) assertLocalOrigin(input.blob.api);
  const env: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  if (input.blob) {
    env.BLOB_READ_WRITE_TOKEN = input.blob.token;
    env.BLOB_STORE_ID = input.blob.storeId;
    env.VERCEL_BLOB_API_URL = input.blob.api;
  }
  for (const key of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LOCALAPPDATA", "APPDATA"]) if (process.env[key]) env[key] = process.env[key];
  return { ...env, NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1", SCAN_SOURCES: "fixture", SCAN_FIXTURE: "unavailable-ig", NEXT_PUBLIC_SITE_URL: input.app, APP_ORIGIN: input.app, DATABASE_URL: input.databaseUrl, SME_TEST_IDENTITY: "owned-local", SME_TEST_IDENTITY_URL: input.api, SME_TEST_IDENTITY_SECRET: input.identitySecret, NODE_OPTIONS: `--require=${process.cwd().replaceAll("\\", "/")}/test/e2e/transport-guard.cjs`, RATE_LIMIT_SECRET: randomUUID(), LLM_BASE_URL: `${input.llm}/v1`, LLM_API_KEY: "local-fixture-only", LLM_MODEL: "fixture", WORKSPACE_CLAIM_VIA_OAUTH_ENABLED: "false", OFFER_PROMOTIONS_ENABLED: "true", WORK_PACKS_ENABLED: "true", CONTEXTUAL_ASSISTANT_ENABLED: "true", PREVIEW_DRAFT_ENABLED: "true", ACTION_BULK_ASSIGN_ENABLED: "true", STOCK_PHOTOS: "off", ...(process.env.CONVERSATION_STUDIO_ENABLED === "true" ? { CONVERSATION_HOME_ENABLED: "true", CONVERSATION_STUDIO_ENABLED: "true" } : {}) };
}
export async function listen(server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local server port");
  return `http://127.0.0.1:${address.port}`;
}

export function closeLocalServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    // Shut the listener before releasing sockets, including unfinished bodies.
    server.closeAllConnections();
  });
}
