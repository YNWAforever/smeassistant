import { createHash, randomBytes } from "node:crypto";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

import { test, expect, signIn } from "../../test/e2e/fixtures";

const TOOLS = ["shop_summary", "open_tasks", "what_changed", "weekly_brief", "shop_facts"];
const REDIRECT = "http://127.0.0.1:65011/cb";

type Facts = { facts: { source?: unknown; observed_at?: unknown; fact_type?: unknown }[]; note?: string };

test("mcp: register, consent with PKCE, five read-only tools, refresh and disconnect", async ({ page, merchant, environment }) => {
  const app = environment.app;

  // 1. Discovery documents.
  const probe = await fetch(`${app}/.well-known/oauth-protected-resource`, { redirect: "manual" });
  const probeText = await probe.text();
  expect(`${probe.status} ${probe.headers.get("content-type")} ${probe.headers.get("location")} ${probeText.slice(0, 200)}`).toMatch(/^200 application\/json/);
  const resource = JSON.parse(probeText) as { resource: string; authorization_servers: string[] };
  expect(resource.resource).toBe(`${app}/api/mcp`);
  const meta = await (await fetch(`${app}/.well-known/oauth-authorization-server`)).json() as { authorization_endpoint: string; token_endpoint: string; registration_endpoint: string; code_challenge_methods_supported: string[] };
  expect(meta.code_challenge_methods_supported).toContain("S256");
  expect(meta.token_endpoint).toBe(`${app}/api/mcp/oauth/token`);

  // 2. Dynamic client registration.
  const registered = await fetch(`${app}/api/mcp/oauth/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Acceptance AI", redirect_uris: [REDIRECT] }),
  });
  expect(registered.status).toBe(201);
  const { client_id: clientId } = await registered.json() as { client_id: string };

  // 3. Consent in the browser, signed in as the owner.
  await signIn(page, environment, merchant);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(8).toString("hex");
  const authorize = new URLSearchParams({ client_id: clientId, redirect_uri: REDIRECT, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state, scope: "kinnso.read" });

  // Nothing listens on the redirect URI: the browser request to it is the hand-over, so read the code from that request.
  const handover = page.waitForRequest((request) => request.url().startsWith(REDIRECT), { timeout: 60_000 });
  await page.goto(`/en/connect-ai?${authorize.toString()}`);
  await page.locator("#mcp-workspace").selectOption(merchant.workspaceId);
  await page.getByRole("button", { name: "Allow read-only access", exact: true }).click();
  const done = new URL((await handover).url());
  expect(done.searchParams.get("state")).toBe(state);
  const code = done.searchParams.get("code");
  expect(code).toBeTruthy();

  // 4. Exchange the code with the PKCE verifier.
  const token = async (params: Record<string, string>) => fetch(meta.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(params).toString() });
  const exchanged = await token({ grant_type: "authorization_code", client_id: clientId, code: code!, redirect_uri: REDIRECT, code_verifier: verifier });
  expect(exchanged.status).toBe(200);
  const tokens = await exchanged.json() as { access_token: string; refresh_token: string; token_type: string };
  expect(tokens.token_type.toLowerCase()).toBe("bearer");
  expect(tokens.refresh_token).toBeTruthy();

  // 5. tools/list and all five tools, through the SDK client.
  const connect = async (accessToken: string) => {
    const client = new Client({ name: "acceptance", version: "1.0.0" });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${app}/api/mcp`), { requestInit: { headers: { authorization: `Bearer ${accessToken}` } } }));
    return client;
  };
  const client = await connect(tokens.access_token);
  const listed = await client.listTools();
  expect(listed.tools.map((tool) => tool.name).sort()).toEqual([...TOOLS].sort());
  for (const name of TOOLS) {
    const result = await client.callTool({ name, arguments: {} });
    expect(result.isError, name).toBeFalsy();
    const body = result.structuredContent as Facts;
    expect(Array.isArray(body.facts), name).toBe(true);
    if (body.facts.length === 0) expect(typeof body.note, `${name} no-scan note`).toBe("string");
    for (const fact of body.facts) {
      expect(typeof fact.source, name).toBe("string");
      expect(fact.observed_at === null || typeof fact.observed_at === "string", name).toBe(true);
      expect(typeof fact.fact_type, name).toBe("string");
    }
  }
  await client.close();

  // 6. Refresh the token once.
  const refreshed = await token({ grant_type: "refresh_token", client_id: clientId, refresh_token: tokens.refresh_token });
  expect(refreshed.status).toBe(200);
  const next = await refreshed.json() as { access_token: string; refresh_token: string };
  expect(next.access_token).not.toBe(tokens.access_token);
  const refreshedClient = await connect(next.access_token);
  expect((await refreshedClient.listTools()).tools).toHaveLength(5);
  await refreshedClient.close();

  // 7. Disconnect in Settings; the next call is refused with 401.
  await page.goto(`/en/owner/${merchant.slug}/settings/connected-ais`);
  await expect(page.getByText("Acceptance AI")).toBeVisible();
  await page.getByRole("button", { name: /^Disconnect/ }).click();
  await expect(page.getByText("No AI app is connected")).toBeVisible({ timeout: 30_000 });
  const after = await fetch(`${app}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${next.access_token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shop_summary", arguments: {} } }),
  });
  expect(after.status).toBe(401);
});
