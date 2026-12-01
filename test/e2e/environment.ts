import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, lstatSync, mkdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { Pool } from "pg";
import { applyMigrations } from "../../scripts/neon/migrations";
import { PostgresFixtureCleanupError, startNeonDatabaseFixture, type NeonDatabaseFixture } from "../integration/neon-database";
import { isolatedEnv } from "./safety";
import { startLlmServer, type LlmFixtureOutput } from "./llm-server";
import type { LocalBlobConfig } from "./blob-server";
import { startIdentityServer } from "./identity-server";
import { reserveLoopbackPort, type ReservedLoopbackPort } from "./reserved-port";
import { cleanupFixtures } from "./fixture-cleanup";
export type FixtureCompletionFault = "binding" | "mapping" | "revoked" | "upstream" | "cancelled" | null;
export class DevelopmentServerConflictError extends Error {}
export class AcceptanceEnvFileError extends Error {}
export const acceptanceNextCli = "node_modules/next/dist/bin/next";
export interface AcceptanceEnvironment { app:string; api:string; mail:string; llm:string; db:string; serverExited:AbortSignal; expireLink(link:string):void; expireCode(email:string):Promise<void>; expireSessions(email:string):Promise<void>; selectGoogleAccount(email:string):Promise<void>; setFixtureFault(fault:FixtureCompletionFault):Promise<void>; holdCompletion():Promise<void>; releaseCompletion():Promise<void>; stop():Promise<void> }
const owned = new Map<string, { databaseName: string; dockerArgs: readonly string[] }>();
export function sql(db:string,query:string):string {
 const database = owned.get(db);
  if (!database) throw new Error("Refusing SQL outside owned acceptance database");
 return execFileSync("docker",[...database.dockerArgs,"exec","-i",db,"psql","-U","postgres","-d",database.databaseName,"-v","ON_ERROR_STOP=1","-Atq"],{input:query,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:30_000,windowsHide:true}).trim();
}
async function waitForNext(url: string, child: ChildProcess, serverExited: AbortSignal, signal?: AbortSignal) {
  const stop = signal ? AbortSignal.any([signal, serverExited]) : serverExited;
  const checkStartup = () => {
    signal?.throwIfAborted();
    if (serverExited.aborted || nextExited(child)) throw new Error("Acceptance Next process exited before readiness");
  };
  for (let attempt = 0; attempt < 120; attempt += 1) {
    checkStartup();
    const requestSignal = AbortSignal.any([stop, AbortSignal.timeout(1000)]);
    const response = await fetch(url, { signal: requestSignal, redirect: "manual" }).catch(() => null);
    // Readiness uses the response headers. Release the unused body on each attempt.
    void response?.body?.cancel().catch(() => undefined);
    checkStartup();
    const contentType = response?.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (response?.status === 200 && contentType === "text/html") return;
    await delay(500, undefined, { signal: stop }).catch(error => {
      checkStartup();
      throw error;
    });
  }
  checkStartup();
  throw new Error(`Acceptance service not healthy: ${new URL(url).origin}`);
}
function nextExited(next: ChildProcess) {
  return next.exitCode !== null || next.signalCode !== null;
}

function waitForNextExit(next: ChildProcess, timeoutMs: number) {
  if (nextExited(next)) return Promise.resolve();
  return new Promise<void>(resolve => {
    const timer = setTimeout(() => {
      next.off("exit", onExit);
      resolve();
    }, timeoutMs);
    function onExit() {
      clearTimeout(timer);
      resolve();
    }
    next.once("exit", onExit);
  });
}

async function stopNext(next: ChildProcess | undefined) {
  if (!next || nextExited(next)) return;
  if (next.pid) {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(next.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true, timeout: 5_000 });
      } catch { /* Check the exit state before reporting incomplete cleanup. */ }
    } else {
      try { process.kill(-next.pid, "SIGTERM"); } catch { next.kill(); }
    }
  }
  await waitForNextExit(next, 5_000);
  if (!nextExited(next) && next.pid && process.platform !== "win32") {
    try { process.kill(-next.pid, "SIGKILL"); } catch { /* The group may have just exited. */ }
    await waitForNextExit(next, 1_000);
  }
  if (!nextExited(next)) throw new Error("Acceptance cleanup could not confirm owned Next process exit");
}

export interface AcceptanceDatabaseGate {
 tmpfs?:boolean;
 quiet?:boolean;
 dockerArgs?: readonly string[];
 beforeUse(fixture:NeonDatabaseFixture):Promise<void>;
 runtimeReady?(databaseUrl:string):void;
}
export function assertNoAcceptanceEnvFiles() {
  for (const file of [".env", ".env.local", ".env.development", ".env.development.local"]) {
    let present: boolean;
    try {
      present = lstatSync(file, { throwIfNoEntry: false }) !== undefined;
    } catch {
      throw new AcceptanceEnvFileError(`Acceptance could not check ${file}. Check access to that entry in the pilot checkout before retrying.`);
    }
    if (present) {
      throw new AcceptanceEnvFileError(`Acceptance refuses ${file}. Move that entry out of the pilot checkout before retrying.`);
    }
  }
}

export async function startEnvironment(requestedPort?:number, databaseGate?:AcceptanceDatabaseGate, fixtures?: {
  blob?: LocalBlobConfig;
  llmOutput?: LlmFixtureOutput;
  signal?: AbortSignal;
  onStartupStep?: (step: string) => void;
}):Promise<AcceptanceEnvironment> {
 assertNoAcceptanceEnvFiles();
  const signal = fixtures?.signal;
  const dockerArgs = [...(databaseGate?.dockerArgs ?? [])];
  signal?.throwIfAborted();
 let fixture:NeonDatabaseFixture|undefined,next:ChildProcess|undefined;
 let appPortReservation:ReservedLoopbackPort|undefined;
 let llm:Awaited<ReturnType<typeof startLlmServer>>|undefined;
 let identity:Awaited<ReturnType<typeof startIdentityServer>>|undefined;
  const stop = (databaseRollbackError?: PostgresFixtureCleanupError) => {
    const database = databaseRollbackError ?? fixture;
    let databaseLabel = "the session database";
    if (database) {
      databaseLabel += ` in Docker container "${database.containerName}"`;
      if (database.containerId && /^[0-9a-f]{64}$/.test(database.containerId)) {
        databaseLabel += ` (ID ${database.containerId})`;
      }
    }
    return cleanupFixtures([
      ["the reserved port", () => appPortReservation?.release()],
      ["the local Next server", () => stopNext(next)],
      ["the local identity fixture", () => identity?.stop()],
      ["the local drafting fixture", () => llm?.stop()],
      [databaseLabel, () => {
        if (databaseRollbackError) throw databaseRollbackError;
        if (!fixture) return;
        owned.delete(fixture.containerName);
        fixture.stop();
      }],
    ]);
  };
  try {
    fixtures?.onStartupStep?.("starting the temporary database");
    // Hold the port while the database, Auth and LLM fixtures bind their own ports.
    appPortReservation=await reserveLoopbackPort(requestedPort);
    const appPort=appPortReservation.port;
    fixture=await startNeonDatabaseFixture("test",{tmpfs:databaseGate?.tmpfs,signal,dockerArgs});
    // A caller may require independently inspected identity before migrations
    // or any database client. The existing exact-ID cleanup still owns failure.
    signal?.throwIfAborted();
    await databaseGate?.beforeUse(fixture);
    signal?.throwIfAborted();
    fixtures?.onStartupStep?.("preparing the local database schema");
    owned.set(fixture.containerName, { databaseName: fixture.databaseName, dockerArgs });
    const owner=new Pool({connectionString:fixture.databaseUrl,connectionTimeoutMillis:10_000,statement_timeout:30_000});
    try {await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS");await applyMigrations(owner);await owner.query("CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");}finally{await owner.end();}
    const runtime=new URL(fixture.databaseUrl);runtime.username="fixture_runtime";runtime.password="fixture-only";
    signal?.throwIfAborted();
    databaseGate?.runtimeReady?.(runtime.href);
    signal?.throwIfAborted();
    fixtures?.onStartupStep?.("starting local sign-in and drafting services");
    const app=`http://localhost:${appPort}`,secret=randomBytes(32).toString("hex");
    identity=await startIdentityServer(app,secret);
    signal?.throwIfAborted();
    llm=await startLlmServer(fixtures?.llmOutput);
    signal?.throwIfAborted();
    const quiet = databaseGate?.quiet === true;
    if (!quiet) mkdirSync("test-results", { recursive: true });
    await appPortReservation.release();
    fixtures?.onStartupStep?.("starting the local web server");
    // Local shared dependency junctions are outside Turbopack's filesystem root.
    // Opt in explicitly for that checkout; CI keeps its default bundler.
    const nextEnv = isolatedEnv({ app, api: identity.url, llm: llm.url, databaseUrl: runtime.href, identitySecret: secret, blob: fixtures?.blob });
    if (quiet) nextEnv.SME_TEST_QUIET = "1";
    signal?.throwIfAborted();
    assertNoAcceptanceEnvFiles();
    const child = spawn(process.execPath,[acceptanceNextCli,"dev",...(process.env.SME_TEST_WEBPACK==="1"?["--webpack"]:[]),"--hostname","127.0.0.1","--port",String(appPort)],{env:nextEnv,stdio:["ignore","pipe","pipe"],windowsHide:true,detached:process.platform!=="win32"});
    const serverExit = new AbortController();
    child.once("exit", () => serverExit.abort());
    // A failed spawn emits error without exit. Only a started process needs stopNext.
    await once(child, "spawn");
    next = child;
    const output = quiet ? null : createWriteStream("test-results/fixture-next.log", { flags: "a" });
    let startupStderr = "";
    const captureStartupStderr = (chunk: Buffer) => {
      startupStderr = (startupStderr + chunk.toString()).slice(-4096);
    };
    next.stderr?.on("data", captureStartupStderr);
    if(output){next.stdout?.pipe(output);next.stderr?.pipe(output);next.once("exit",()=>output.end());}
    else {next.stdout?.resume();next.stderr?.resume();}
    try {
      await waitForNext(`${app}/en/owner/sign-in`, next, serverExit.signal, signal);
    } catch (error) {
      if (!signal?.aborted && stripVTControlCharacters(startupStderr).includes("Another next dev server is already running")) {
        throw new DevelopmentServerConflictError("A Next development server is already running in this checkout. Wait for it to stop before retrying.");
      }
      throw error;
    } finally {
      next.stderr?.off("data", captureStartupStderr);
    }
    signal?.throwIfAborted();
    const control = async (path: string, body: object) => {
      const response = await fetch(`${identity!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "x-fixture-origin": app }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`fixture_control_failed:${response.status}`);
    };
    return { app, api: app, mail: identity.url, llm: llm.url, db: fixture.containerName, serverExited: serverExit.signal, expireLink: identity.expireLink,
      expireCode: async (email: string) => control("/test/expire-code", { email }),
      expireSessions: async (email: string) => control("/test/expire-sessions", { email }),
      selectGoogleAccount: async (email: string) => control("/test/google-account", { email }),
      setFixtureFault: async (fault: FixtureCompletionFault) => control("/test/fault", { fault }),
      holdCompletion: async () => control("/test/completion-hold", {}),
      releaseCompletion: async () => control("/test/completion-release", {}), stop };
  } catch (error) {
    await stop(error instanceof PostgresFixtureCleanupError ? error : undefined);
    throw error;
  }
}
