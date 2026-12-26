import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, createWriteStream, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { Pool } from "pg";
import { applyMigrations } from "../../scripts/neon/migrations";
import { startNeonDatabaseFixture, type NeonDatabaseFixture } from "../integration/neon-database";
import { isolatedEnv } from "./safety";
import { startLlmServer } from "./llm-server";
import { startIdentityServer } from "./identity-server";
import { startGoogleReplyServer } from "./google-reply-server";
import { reserveLoopbackPort, type ReservedLoopbackPort } from "./reserved-port";
export type FixtureCompletionFault = "binding" | "mapping" | "revoked" | "upstream" | "cancelled" | null;
export interface AcceptanceEnvironment { app:string; api:string; mail:string; llm:string; db:string; expireLink(link:string):void; expireCode(email:string):Promise<void>; expireSessions(email:string):Promise<void>; selectGoogleAccount(email:string):Promise<void>; setFixtureFault(fault:FixtureCompletionFault):Promise<void>; holdCompletion():Promise<void>; releaseCompletion():Promise<void>; restartWithCampaignDisabled():Promise<void>; googleReply?: Pick<Awaited<ReturnType<typeof startGoogleReplyServer>>, "seed">; stop():Promise<void> }
const owned=new Map<string,string>();
export function sql(db:string,query:string):string {
 const database=owned.get(db);if(!database) throw new Error("Refusing SQL outside owned acceptance database");
 return execFileSync("docker",["exec","-i",db,"psql","-U","postgres","-d",database,"-v","ON_ERROR_STOP=1","-Atq"],{input:query,encoding:"utf8",stdio:["pipe","pipe","pipe"],timeout:60_000,windowsHide:true}).trim();
}
async function healthy(url:string,child?:ChildProcess) {
 for(let i=0;i<120;i++){if(child && (child.exitCode !== null || child.signalCode !== null)) throw new Error("Acceptance Next process exited before readiness");try{if((await fetch(url,{signal:AbortSignal.timeout(1000)})).ok)return;}catch{}await new Promise(r=>setTimeout(r,500));}
 throw new Error(`Acceptance service not healthy: ${new URL(url).origin}`);
}
export interface AcceptanceDatabaseGate {
 tmpfs?:boolean;
 quiet?:boolean;
 beforeUse(fixture:NeonDatabaseFixture):Promise<void>;
 runtimeReady?(databaseUrl:string):void;
}
export async function startEnvironment(requestedPort?:number, databaseGate?:AcceptanceDatabaseGate, options: {
  googleReply?: boolean; claimVerification?: boolean; incompleteInstagram?: boolean;
} = {}):Promise<AcceptanceEnvironment> {
 for(const file of [".env",".env.local",".env.development",".env.development.local"])if(existsSync(file))throw new Error(`Acceptance refuses ${file}`);
 let fixture:NeonDatabaseFixture|undefined,next:ChildProcess|undefined;
 let appPortReservation:ReservedLoopbackPort|undefined;
 let llm:Awaited<ReturnType<typeof startLlmServer>>|undefined;
 let identity:Awaited<ReturnType<typeof startIdentityServer>>|undefined;
 let googleReply:Awaited<ReturnType<typeof startGoogleReplyServer>>|undefined;
 const fixtureToken = randomBytes(4).toString("hex");
 const privateDist = `.next/f-${fixtureToken}`;
 const nextRoot = resolve(".next");
 const tsconfigPath = resolve(".next", `f-${fixtureToken}.tsconfig.json`);
 let ownsOutput = false;
  const stopNext = async () => {
    const child = next;
    if (!child?.pid) return;
    const exited = () => child.exitCode !== null || child.signalCode !== null;
    const waitForExit = (timeoutMs: number) => new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(timer);
        child.off("exit", finish);
        resolve();
      };
      const timer = setTimeout(finish, timeoutMs);
      child.once("exit", finish);
      if (exited()) finish();
    });
    if (!exited()) {
      if (process.platform === "win32") {
        try {
          execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"],
            { stdio: "ignore", windowsHide: true, timeout: 10_000 });
        } catch {}
      } else {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill(); }
      }
      await waitForExit(5_000);
    }
    if (!exited() && process.platform !== "win32") {
      try { process.kill(-child.pid, "SIGKILL"); } catch {}
      await waitForExit(1_000);
    }
    if (!exited()) throw new Error("Acceptance cleanup could not confirm owned Next process exit");
    next = undefined;
  };
  const stop = async () => {
    try {
      await appPortReservation?.release();
      await stopNext();
    } finally {
      await identity?.stop();
      await googleReply?.stop();
      await llm?.stop();
      if (fixture) { owned.delete(fixture.containerName); fixture.stop(); }
      const expected = resolve(privateDist);
      if (ownsOutput && existsSync(expected)) {
        const actual = realpathSync(expected);
        if (realpathSync(nextRoot) !== nextRoot || dirname(actual) !== nextRoot || basename(actual) !== basename(expected)) {
          throw new Error("Refusing cleanup outside the owned Next fixture output");
        }
        await rm(actual, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
      if (ownsOutput && dirname(tsconfigPath) === nextRoot) await rm(tsconfigPath, { force: true });
    }
  };
  try {
    // Hold the port while the database, Auth and LLM fixtures bind their own ports.
    appPortReservation=await reserveLoopbackPort(requestedPort);
    const appPort=appPortReservation.port;
    fixture=await startNeonDatabaseFixture("test",{tmpfs:databaseGate?.tmpfs});
    // A caller may require independently inspected identity before migrations
    // or any database client. The existing exact-ID cleanup still owns failure.
    await databaseGate?.beforeUse(fixture);
    owned.set(fixture.containerName,fixture.databaseName);
    const owner=new Pool({connectionString:fixture.databaseUrl,connectionTimeoutMillis:10_000,statement_timeout:30_000});
    try {await owner.query("CREATE ROLE sme_app_runtime NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS");await applyMigrations(owner);await owner.query("CREATE ROLE fixture_runtime LOGIN PASSWORD 'fixture-only' IN ROLE sme_app_runtime");}finally{await owner.end();}
    const runtime=new URL(fixture.databaseUrl);runtime.username="fixture_runtime";runtime.password="fixture-only";
    databaseGate?.runtimeReady?.(runtime.href);
    const app=`http://localhost:${appPort}`,secret=randomBytes(32).toString("hex");
    identity=await startIdentityServer(app,secret);llm=await startLlmServer();
    if (options.googleReply) googleReply=await startGoogleReplyServer(secret);
    mkdirSync("test-results",{recursive:true});
    mkdirSync(".next", { recursive: true });
    if (realpathSync(resolve(".next")) !== resolve(".next")) throw new Error("Owned Next fixture requires a local output directory");
    mkdirSync(privateDist);
    ownsOutput = true;
    writeFileSync(tsconfigPath, JSON.stringify({
      extends: "../tsconfig.json", compilerOptions: { baseUrl: "..", paths: { "@/*": ["./*"] } },
    }));
    const appEnv = isolatedEnv({ app, api: identity.url, llm: llm.url, databaseUrl: runtime.href, identitySecret: secret });
    appEnv.SME_TEST_NEXT_DIST = privateDist;
    if (options.incompleteInstagram) appEnv.SCAN_FIXTURE = "incomplete-ig";
    if (googleReply) Object.assign(appEnv, {
      GBP_REPLY_PUBLISH_ENABLED: "true", SME_TEST_GBP_REPLY_ORIGIN: googleReply.url,
      OAUTH_TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"), SCAN_FIXTURE: "tw-cafe",
      NEXT_PUBLIC_TW_LINE_URL: "https://line.me/R/ti/p/@kinnso-fixture-local",
    });
    if (options.claimVerification) Object.assign(appEnv, {
      WORKSPACE_CLAIM_VIA_OAUTH_ENABLED: "true", GOOGLE_OAUTH_CLIENT_ID: "owned-fixture-client",
      GOOGLE_OAUTH_CLIENT_SECRET: randomBytes(32).toString("hex"),
      GOOGLE_OAUTH_REDIRECT_URI: `${app}/api/oauth/google/callback`,
      GOOGLE_OAUTH_CLAIM_REDIRECT_URI: `${app}/api/oauth/google/claim/callback`,
      OAUTH_TOKEN_ENCRYPTION_KEY: appEnv.OAUTH_TOKEN_ENCRYPTION_KEY ?? randomBytes(32).toString("base64"),
    });
    // Local shared dependency junctions are outside Turbopack's filesystem root.
    // Opt in explicitly for that checkout; CI keeps its default bundler.
    const nextArgs = ["node_modules/next/dist/bin/next", "dev",
      ...(process.env.SME_TEST_WEBPACK === "1" ? ["--webpack"] : []), "--hostname", "127.0.0.1", "--port", String(appPort)];
    const startNext = async (env: NodeJS.ProcessEnv, port: ReservedLoopbackPort) => {
      await port.release();
      if (ownsOutput) {
        const expected = resolve(privateDist);
        if (existsSync(expected)) {
          const actual = realpathSync(expected);
          if (realpathSync(nextRoot) !== nextRoot || dirname(actual) !== nextRoot || basename(actual) !== basename(expected)) {
            throw new Error("Refusing reset outside the owned Next fixture output");
          }
          await rm(actual, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        }
        mkdirSync(expected, { recursive: true });
      }
      const child = spawn(process.execPath, nextArgs, {
        env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
      });
      next = child;
      if (databaseGate?.quiet) {
        child.stdout?.resume();
        child.stderr?.resume();
      } else {
        const output = createWriteStream("test-results/fixture-next.log", { flags: "a" });
        child.stdout?.pipe(output, { end: false });
        child.stderr?.pipe(output, { end: false });
        child.once("close", () => output.end());
      }
      await once(child, "spawn");
      await healthy(`${app}/en/owner/sign-in`, child);
    };
    await startNext(appEnv, appPortReservation);
    const control = async (path: string, body: object) => {
      const response = await fetch(`${identity!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "x-fixture-origin": app }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error(`fixture_control_failed:${response.status}`);
    };
    return { app, api: app, mail: identity.url, llm: llm.url, db: fixture.containerName, expireLink: identity.expireLink,
      ...(googleReply ? { googleReply: { seed: googleReply.seed } } : {}),
      expireCode: async (email: string) => control("/test/expire-code", { email }),
      expireSessions: async (email: string) => control("/test/expire-sessions", { email }),
      selectGoogleAccount: async (email: string) => control("/test/google-account", { email }),
      setFixtureFault: async (fault: FixtureCompletionFault) => control("/test/fault", { fault }),
      holdCompletion: async () => control("/test/completion-hold", {}),
      releaseCompletion: async () => control("/test/completion-release", {}),
      restartWithCampaignDisabled: async () => {
        if (appEnv.STUDIO_CAMPAIGN_ENABLED !== "true") throw new Error("Acceptance campaign must start enabled");
        await stopNext();
        // Reclaim the same origin only after the owned server has stopped.
        appPortReservation = await reserveLoopbackPort(appPort);
        await startNext({ ...appEnv, STUDIO_CAMPAIGN_ENABLED: "false" }, appPortReservation);
      }, stop };
  }catch(error){await stop();throw error;}
}
