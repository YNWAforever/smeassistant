import "server-only";

type FixtureEnv = Record<string, string | undefined>;

function originOf(env: FixtureEnv): URL | null {
  if ((env.NODE_ENV !== "development" && env.NODE_ENV !== "test") || env.VERCEL_ENV === "production" ||
    env.SCAN_SOURCES !== "fixture" || env.SME_TEST_IDENTITY !== "owned-local" ||
    !/^[a-f0-9]{64}$/.test(env.SME_TEST_IDENTITY_SECRET ?? "") ||
    !env.SME_TEST_GBP_REPLY_ORIGIN || Buffer.from(env.OAUTH_TOKEN_ENCRYPTION_KEY ?? "", "base64").length < 32) return null;
  try {
    const origin = new URL(env.SME_TEST_GBP_REPLY_ORIGIN);
    return origin.protocol === "http:" && origin.hostname === "127.0.0.1" && origin.port && origin.pathname === "/" &&
      !origin.search && !origin.hash && !origin.username && !origin.password ? origin : null;
  } catch {
    return null;
  }
}

const API_ORIGINS = new Set([
  "https://mybusiness.googleapis.com",
  "https://mybusinessaccountmanagement.googleapis.com",
  "https://mybusinessbusinessinformation.googleapis.com",
]);

export function replyPilotFetch(env: FixtureEnv = process.env, send: typeof fetch = fetch): typeof fetch | null {
  const origin = originOf(env);
  if (!origin) return null;
  const secret = env.SME_TEST_IDENTITY_SECRET!;
  return async (input, init) => {
    const source = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    if (!API_ORIGINS.has(source.origin) || source.username || source.password ||
      (method !== "GET" && method !== "PUT")) throw new Error("reply_fixture_transport_refused");
    const target = new URL(origin);
    target.pathname = `/fixture/google-reply${source.pathname}`;
    target.search = source.search;
    const headers = new Headers({ authorization: `Bearer ${secret}` });
    if (method === "PUT") headers.set("content-type", "application/json");
    return send(target, { method, headers, body: init?.body, signal: init?.signal, redirect: "error", cache: "no-store" });
  };
}

export function replyPilotAvailable(env: FixtureEnv = process.env): boolean {
  return env.GBP_REPLY_PUBLISH_ENABLED === "true" && originOf(env) !== null;
}
