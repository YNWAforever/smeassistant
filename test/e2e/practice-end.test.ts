import { execFile } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { mkdtemp, rm, rmdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { pendingPracticeDownloadMessage, practiceEndOutcome, waitForPracticeEnd, watchPracticeTerminal } from "./practice-end";

function startWait() {
  const page = Object.assign(new EventEmitter(), { isClosed: () => false });
  const input = new PassThrough();
  const stop = new AbortController();
  const server = new AbortController();
  const result = waitForPracticeEnd(page, stop.signal, { input, serverExited: server.signal });
  return { page, input, stop, server, result };
}

it("names only distinct unfinished download files and omits the cue when none remain", () => {
  expect(pendingPracticeDownloadMessage([])).toBeNull();
  expect(pendingPracticeDownloadMessage(["練習雞飯相.jpg", "review-response-v2.md", "review-response-v2.md", "social-post-v1.md"]))
    .toBe("Practice downloads still unconfirmed when ending: review-response-v2.md, social-post-v1.md, 練習雞飯相.jpg.");
});

describe("practice terminal before handoff", () => {
  // Each case starts a fresh Node process and loads tsx and Playwright before preflight.
  const launcherTimeoutMs = 45_000;
  it.each([
    { label: "headed session with a development environment file", args: [], entry: "file", error: "Acceptance refuses .env.local. Move that entry out", headedCleanup: true },
    { label: "headed session with a dangling environment link", args: [], entry: "link", error: "Acceptance refuses .env.local. Move that entry out", headedCleanup: true },
    { label: "headed session without the Next.js CLI", args: ["--mobile"], entry: null, error: "Practice could not read the Next.js CLI", headedCleanup: true },
    { label: "preflight without the Next.js CLI", args: ["--preflight"], entry: null, error: "Practice could not read the Next.js CLI", headedCleanup: false },
  ])("stops before creating fixtures for $label", async ({ args, entry, error, headedCleanup }) => {
    const directory = await mkdtemp(join(tmpdir(), "kinnso-practice-prerequisite-"));
    const dotenv = join(directory, ".env.local");
    try {
      if (entry === "file") await writeFile(dotenv, "", { flag: "wx" });
      if (entry === "link") await symlink(join(directory, "missing-target"), dotenv, process.platform === "win32" ? "junction" : "dir");
      const launcher = fileURLToPath(new URL("./pilot-session.ts", import.meta.url));
      const launch = promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), launcher, ...args], {
        cwd: directory, timeout: launcherTimeoutMs, windowsHide: true,
        env: { ...process.env, TSX_TSCONFIG_PATH: fileURLToPath(new URL("../../tsconfig.json", import.meta.url)) },
      });
      const output = headedCleanup
        ? /^Checking local practice prerequisites…\r?\nPractice ended\. Local practice setup was cleared before Chromium opened\.\r?\n$/
        : /^Checking local practice prerequisites…\r?\n$/;
      await expect(launch).rejects.toMatchObject({
        code: 1,
        stderr: expect.stringContaining(error),
        stdout: expect.stringMatching(output),
      });
    } finally {
      await rm(dotenv, { force: true });
      await rmdir(directory);
    }
  }, launcherTimeoutMs + 5_000);

  it("reports terminal loss during startup without needing a browser", async () => {
    const input = new PassThrough();
    const terminal = watchPracticeTerminal(input);
    const stopped = new Promise<void>(resolve => terminal.signal.addEventListener("abort", () => resolve(), { once: true }));
    input.end("unfinished");
    await stopped;
    expect(terminal.reason).toBe("terminal-ended");
    expect(input.isPaused()).toBe(true);
  });

  it("reuses the same terminal watcher after opening the browser", async () => {
    const input = new PassThrough();
    const terminal = watchPracticeTerminal(input);
    const page = Object.assign(new EventEmitter(), { isClosed: () => false });
    const stopped = waitForPracticeEnd(page, new AbortController().signal, { terminal });
    expect(input.listenerCount("data")).toBe(1);
    input.write("\n");
    expect(await stopped).toBe("enter");
    expect(terminal.reason).toBe("enter");
    expect(input.listenerCount("data")).toBe(0);
    expect(getEventListeners(terminal.signal, "abort")).toEqual([]);
    input.destroy();
  });
});

describe("practice end reasons", () => {
  it("returns a failure status for crashes and lost terminal input", () => {
    expect(Object.fromEntries(Object.entries(practiceEndOutcome).map(([reason, outcome]) => [reason, outcome.exitCode]))).toEqual({
      enter: 0,
      "tab-closed": 0,
      "tab-crashed": 1,
      "terminal-ended": 1,
      "terminal-error": 1,
      "workspace-exited": 1,
      interrupted: 0,
    });
  });

  it("counts Enter in a split line and removes the shutdown listeners", async () => {
    const { page, input, stop, server, result } = startWait();
    input.write("some typing");
    expect(page.listenerCount("close")).toBe(1);
    input.write(Buffer.from("\r\n"));
    expect(await result).toBe("enter");
    expect(page.eventNames()).toEqual([]);
    expect(getEventListeners(stop.signal, "abort")).toEqual([]);
    expect(getEventListeners(server.signal, "abort")).toEqual([]);
    server.abort();
    for (const event of ["data", "end", "close", "error"]) expect(input.listenerCount(event)).toBe(0);
    expect(input.isPaused()).toBe(true);
    input.destroy();
  });

  it("distinguishes end-of-file after an incomplete line from Enter", async () => {
    const { input, result } = startWait();
    input.setEncoding("utf8");
    input.end("未完成");
    expect(await result).toBe("terminal-ended");
  });

  it("reports a read error independently of the stream closing", async () => {
    const { input, result } = startWait();
    input.destroy(new Error("Test read failure"));
    expect(await result).toBe("terminal-error");
  });

  it.each([["close", "tab-closed"], ["crash", "tab-crashed"]] as const)("reports the first page event %s", async (event, reason) => {
    const { page, input, stop, result } = startWait();
    page.emit(event);
    stop.abort();
    input.end("\n");
    expect(await result).toBe(reason);
    input.destroy();
  });

  it("preserves interruption when Chromium subsequently closes", async () => {
    const { page, input, stop, result } = startWait();
    stop.abort();
    page.emit("close");
    expect(await result).toBe("interrupted");
    input.destroy();
  });

  it("does not wait on an already discarded terminal stream", async () => {
    const page = Object.assign(new EventEmitter(), { isClosed: () => false });
    const input = new PassThrough();
    input.destroy();
    expect(await waitForPracticeEnd(page, new AbortController().signal, { input })).toBe("terminal-ended");
  });

  it("reports workspace exit with the tab and terminal still open", async () => {
    const { page, input, stop, server, result } = startWait();
    server.abort();
    input.write("\n");
    stop.abort();
    expect(await result).toBe("workspace-exited");
    expect(page.isClosed()).toBe(false);
    expect(input.destroyed).toBe(false);
    expect(input.isPaused()).toBe(true);
    expect(page.eventNames()).toEqual([]);
    expect(getEventListeners(stop.signal, "abort")).toEqual([]);
    expect(getEventListeners(server.signal, "abort")).toEqual([]);
    input.destroy();
  });

  it("recognizes a workspace that exited before registering the wait", async () => {
    const page = Object.assign(new EventEmitter(), { isClosed: () => false });
    const input = new PassThrough();
    expect(await waitForPracticeEnd(page, new AbortController().signal, { input, serverExited: AbortSignal.abort() })).toBe("workspace-exited");
    expect(input.isPaused()).toBe(true);
    input.destroy();
  });
});
