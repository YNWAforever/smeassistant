import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const containerId = "a".repeat(64);
const containerName = "sme-neon-it-db-aaaaaaaaaaaa";
const databaseCleanupMessage = `Could not clean up the session database in Docker container "${containerName}" (ID ${containerId}).`;

const fixture = vi.hoisted(() => ({
  releasePort: vi.fn(async () => {}),
  stopIdentity: vi.fn(async () => {}),
  stopLlm: vi.fn(async () => {}),
  stopDatabase: vi.fn(),
  startDatabase: vi.fn(async () => ({
    containerId,
    containerName,
    databaseName: "sme_neon_it_cleanup",
    databaseUrl: "postgresql://127.0.0.1:5401/sme_neon_it_cleanup",
  })),
  spawn: vi.fn(),
  exec: vi.fn(() => "seeded\n"),
  lstat: vi.fn<(path: string) => object | undefined>(() => undefined),
}));

vi.mock("node:child_process", () => ({ execFileSync: fixture.exec, spawn: fixture.spawn }));
vi.mock("node:fs", () => ({ lstatSync: fixture.lstat, createWriteStream: vi.fn(), mkdirSync: vi.fn() }));
vi.mock("pg", () => ({ Pool: class { async query() {} async end() {} } }));
vi.mock("../../scripts/neon/migrations", () => ({ applyMigrations: vi.fn(async () => {}) }));
vi.mock("../integration/neon-database", async importOriginal => ({
  ...await importOriginal<typeof import("../integration/neon-database")>(),
  startNeonDatabaseFixture: async () => ({ ...await fixture.startDatabase(), stop: fixture.stopDatabase }),
}));
vi.mock("./reserved-port", () => ({
  reserveLoopbackPort: async () => ({ port: 3100, release: fixture.releasePort }),
}));
vi.mock("./identity-server", () => ({
  startIdentityServer: async () => ({ url: "http://127.0.0.1:3101", stop: fixture.stopIdentity }),
}));
vi.mock("./llm-server", () => ({
  startLlmServer: async () => ({ url: "http://127.0.0.1:3102", stop: fixture.stopLlm }),
}));

import { PostgresFixtureCleanupError } from "../integration/neon-database";
import { AcceptanceEnvFileError, sql, startEnvironment } from "./environment";
import { cleanupFixtures, FixtureCleanupError } from "./fixture-cleanup";
import { closeLocalServer, listen } from "./safety";

const next = Object.assign(new EventEmitter(), { exitCode: null as number | null, signalCode: null });

beforeEach(() => {
  fixture.spawn.mockImplementation(() => {
    queueMicrotask(() => next.emit("spawn"));
    return next;
  });
});

afterEach(() => {
  next.exitCode = null;
  next.removeAllListeners();
  vi.unstubAllGlobals();
  fixture.lstat.mockReset();
  vi.clearAllMocks();
});

it("reports failed database rollback as incomplete cleanup before handoff", async () => {
  const rollbackError = new PostgresFixtureCleanupError(new Error("startup"), new Error("Docker removal failed"), containerName, containerId);
  fixture.startDatabase.mockRejectedValueOnce(rollbackError);

  const onStartupStep = vi.fn();
  const failure = await startEnvironment(undefined, undefined, { onStartupStep }).catch((error: unknown) => error);
  expect(onStartupStep).toHaveBeenCalledExactlyOnceWith("starting the temporary database");
  expect(failure).toBeInstanceOf(FixtureCleanupError);
  expect(failure).toMatchObject({
    message: databaseCleanupMessage,
    errors: [expect.objectContaining({ cause: rollbackError })],
  });
  expect(fixture.releasePort).toHaveBeenCalledOnce();
});

it("refuses startup when a dotenv entry cannot be inspected", async () => {
  fixture.lstat.mockImplementationOnce(() => { throw new Error("Access denied"); });

  await expect(startEnvironment()).rejects.toThrow("Acceptance could not check .env. Check access");
  expect(fixture.startDatabase).not.toHaveBeenCalled();
  expect(fixture.spawn).not.toHaveBeenCalled();
});

it("rolls back started fixtures if a dotenv entry appears before Next starts", async () => {
  let entryPresent = false;
  fixture.lstat.mockImplementation(path => entryPresent && path === ".env.development.local" ? {} : undefined);

  const startup = startEnvironment(undefined, { quiet: true, async beforeUse() {} }, {
    onStartupStep: step => { if (step === "starting the local web server") entryPresent = true; },
  });
  await expect(startup).rejects.toBeInstanceOf(AcceptanceEnvFileError);
  await expect(startup).rejects.toThrow("Acceptance refuses .env.development.local. Move that entry out");
  expect(fixture.spawn).not.toHaveBeenCalled();
  expect(fixture.releasePort).toHaveBeenCalled();
  expect(fixture.stopIdentity).toHaveBeenCalledOnce();
  expect(fixture.stopLlm).toHaveBeenCalledOnce();
  expect(fixture.stopDatabase).toHaveBeenCalledOnce();
});

it("rolls back started fixtures when Next emits a spawn error without an exit", async () => {
  const denied = new Error("Injected process creation failure");
  fixture.spawn.mockImplementationOnce(() => {
    queueMicrotask(() => next.emit("error", denied));
    return next;
  });
  const fetchReadiness = vi.fn();
  vi.stubGlobal("fetch", fetchReadiness);

  await expect(startEnvironment(undefined, { quiet: true, async beforeUse() {} })).rejects.toBe(denied);
  expect(fetchReadiness).not.toHaveBeenCalled();
  expect(fixture.releasePort).toHaveBeenCalled();
  expect(fixture.stopIdentity).toHaveBeenCalledOnce();
  expect(fixture.stopLlm).toHaveBeenCalledOnce();
  expect(fixture.stopDatabase).toHaveBeenCalledOnce();
});

it("keeps the selected Docker host for the owned database SQL command", async () => {
  const dockerArgs = ["--host", "unix:///var/run/docker.sock"];
  vi.stubGlobal("fetch", async () => new Response("<title>Sign in</title>", { headers: { "content-type": "text/html" } }));
  const environment = await startEnvironment(undefined, { quiet: true, dockerArgs, async beforeUse() {} });
  try {
    dockerArgs[1] = "tcp://127.0.0.1:1";
    expect(sql(environment.db, "SELECT 1")).toBe("seeded");
    expect(fixture.exec).toHaveBeenCalledExactlyOnceWith("docker", [
      "--host", "unix:///var/run/docker.sock", "exec", "-i", containerName, "psql",
      "-U", "postgres", "-d", "sme_neon_it_cleanup", "-v", "ON_ERROR_STOP=1", "-Atq",
    ], expect.objectContaining({ input: "SELECT 1" }));
  } finally {
    next.exitCode = 0;
    await environment.stop();
  }
  expect(() => sql(environment.db, "SELECT 1")).toThrow("Refusing SQL outside owned acceptance database");
});

it("retries redirected and non-HTML readiness responses without visiting the redirect target", async () => {
  const requests: string[] = [];
  let attempts = 0;
  const server = createServer((req, res) => {
    requests.push(req.url ?? "");
    if (req.url !== "/en/owner/sign-in") {
      res.writeHead(200, { "content-type": "text/html" }).end("<title>Other page</title>");
      return;
    }
    attempts += 1;
    if (attempts === 1) res.writeHead(302, { location: "/other-page" }).end();
    else if (attempts === 2) res.writeHead(200, { "content-type": "application/json" }).end("{}");
    else res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<title>Sign in</title>");
  });
  const origin = await listen(server);
  const originalFetch = globalThis.fetch;
  const fetchAtTestPort = vi.fn((url: string, init: RequestInit) => originalFetch(new URL(new URL(url).pathname, origin), init));
  vi.stubGlobal("fetch", fetchAtTestPort);
  try {
    const environment = await startEnvironment(undefined, { quiet: true, async beforeUse() {} });
    next.exitCode = 0;
    await environment.stop();
    expect(requests).toEqual(Array(3).fill("/en/owner/sign-in"));
    expect(fetchAtTestPort).toHaveBeenLastCalledWith("http://localhost:3100/en/owner/sign-in", expect.objectContaining({ redirect: "manual" }));
  } finally {
    await closeLocalServer(server);
  }
});

it("rolls back when Next exits while the readiness response is arriving", async () => {
  vi.stubGlobal("fetch", async () => {
    next.exitCode = 1;
    next.emit("exit");
    return new Response("<title>Sign in</title>", { headers: { "content-type": "text/html" } });
  });
  await expect(startEnvironment(undefined, { quiet: true, async beforeUse() {} })).rejects.toThrow("Acceptance Next process exited before readiness");
  expect(fixture.stopIdentity).toHaveBeenCalledOnce();
  expect(fixture.stopLlm).toHaveBeenCalledOnce();
  expect(fixture.stopDatabase).toHaveBeenCalledOnce();
});

it.each(["workspace exit", "operator stop"] as const)("cancels a held readiness request on %s", async reason => {
  const operator = new AbortController();
  const stopped = new Error("Operator stopped practice");
  const started = Promise.withResolvers<AbortSignal>();
  const probe = vi.fn(async (_url: string, { signal }: { signal: AbortSignal }) => {
    started.resolve(signal);
    return new Promise<Response>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  vi.stubGlobal("fetch", probe);

  const startup = startEnvironment(undefined, { quiet: true, async beforeUse() {} }, { signal: operator.signal });
  const requestSignal = await started.promise;
  if (reason === "workspace exit") {
    next.exitCode = 1;
    next.emit("exit");
  } else {
    next.exitCode = 0;
    operator.abort(stopped);
  }
  const abortedWithoutTimeout = requestSignal.aborted;
  if (reason === "workspace exit") await expect(startup).rejects.toThrow("Acceptance Next process exited before readiness");
  else await expect(startup).rejects.toBe(stopped);
  expect(abortedWithoutTimeout).toBe(true);
  expect(probe).toHaveBeenCalledOnce();
  expect(fixture.stopIdentity).toHaveBeenCalledOnce();
  expect(fixture.stopLlm).toHaveBeenCalledOnce();
  expect(fixture.stopDatabase).toHaveBeenCalledOnce();
});

it("attempts later cleanup steps when the port or identity cleanup rejects", async () => {
  vi.stubGlobal("fetch", async () => new Response("<title>Sign in</title>", { headers: { "content-type": "text/html" } }));
  const onStartupStep = vi.fn();
  const environment = await startEnvironment(undefined, { quiet: true, async beforeUse() {} }, { onStartupStep });
  expect(onStartupStep.mock.calls).toEqual([
    ["starting the temporary database"],
    ["preparing the local database schema"],
    ["starting local sign-in and drafting services"],
    ["starting the local web server"],
  ]);
  next.exitCode = 0;
  fixture.releasePort.mockRejectedValueOnce(new Error("private port detail"));
  fixture.stopIdentity.mockRejectedValueOnce(new Error("private identity detail"));

  const failure = await environment.stop().catch((error: Error) => error);
  expect(fixture.stopIdentity).toHaveBeenCalledOnce();
  expect(fixture.stopLlm).toHaveBeenCalledOnce();
  expect(fixture.stopDatabase).toHaveBeenCalledOnce();
  expect(failure).toBeInstanceOf(AggregateError);
  expect(failure).toMatchObject({ message: "Could not clean up the reserved port, the local identity fixture." });
});

it("reports the exact container while still removing the session downloads", async () => {
  vi.stubGlobal("fetch", async () => new Response("<title>Sign in</title>", { headers: { "content-type": "text/html" } }));
  const environment = await startEnvironment(undefined, { quiet: true, async beforeUse() {} });
  next.exitCode = 0;
  fixture.stopDatabase.mockImplementationOnce(() => { throw new Error("raw Docker diagnostics"); });
  const clearDownloads = vi.fn();
  const cleanup = cleanupFixtures([
    ["the local workspace", () => environment.stop()],
    ["the session download folder", clearDownloads],
  ]);
  await expect(cleanup).rejects.toMatchObject({ message: databaseCleanupMessage });
  expect(clearDownloads).toHaveBeenCalledOnce();
});
