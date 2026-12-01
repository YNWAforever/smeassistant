import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * A stray `test.only` silently narrows the whole suite: the gate still passes,
 * just with fewer cases. Conflict markers and `debugger` statements are the
 * same class of accidental commit. This walks the source tree (skipping build
 * output and dependencies) and fails with file and line for anything found.
 */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const SELF = fileURLToPath(import.meta.url);
const ROOTS = ["app", "lib", "components", "tests", "test", "e2e", "scripts", "packages", "neon"];
const SKIP = new Set(["node_modules", ".next", ".git", "test-results", "playwright-report", ".claude", ".superpowers", "vendor"]);
const SOURCE = /\.(?:ts|tsx|mjs|cjs|js|jsx)$/;

const FORBIDDEN: [string, RegExp][] = [
  ["focused test", /(?:^|[^\w.])(?:it|test|describe)\.only\s*\(/],
  ["focused alias", /\b(?:fit|fdescribe)\s*\(/],
  ["debugger statement", /\bdebugger\b/],
  ["conflict marker", /^(?:<{7}|={7}|>{7})(?: |$)/m],
];

async function sourceFiles(): Promise<string[]> {
  const files: string[] = [];
  async function walk(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (SKIP.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      // This file necessarily contains the patterns it searches for.
      else if (SOURCE.test(entry.name) && path !== SELF) files.push(path);
    }
  }
  await Promise.all(ROOTS.map(root => walk(join(repoRoot, root))));
  return files;
}

const TRANSIENT = new Set(["EBUSY", "EPERM", "EAGAIN"]);
const DELAYS = [50, 100, 200, 400];

/**
 * Windows briefly locks files another process is writing, and this guard runs
 * alongside the rest of the suite, so contention is normal. Retry a transient
 * error with backoff, skip a file that vanished, and name the file and code if
 * a read still fails — never let it surface as an anonymous test error.
 */
async function readSource(path: string): Promise<string | null> {
  for (let attempt = 0; attempt <= DELAYS.length; attempt += 1) {
    try {
      return await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "unknown";
      if (code === "ENOENT") return null;
      if (!TRANSIENT.has(code)) throw new Error(`could not read ${relative(repoRoot, path)}: ${code}`, { cause: error });
      const delay = DELAYS[attempt];
      if (delay === undefined) break;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  return readLater(path);
}

async function readLater(path: string): Promise<string | null> {
  await new Promise(resolve => setTimeout(resolve, 500));
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "unknown";
    if (code === "ENOENT") return null;
    throw new Error(`could not read ${relative(repoRoot, path)} after a final retry: ${code}`, { cause: error });
  }
}

it("holds no focused tests, debugger statements or conflict markers", async () => {
  const files = await sourceFiles();
  expect(files.length).toBeGreaterThan(1_000);

  const violations: string[] = [];
  const batchSize = 16;
  for (let start = 0; start < files.length; start += batchSize) {
    const batch = files.slice(start, start + batchSize);
    await Promise.all(batch.map(async path => {
      const text = await readSource(path);
      if (text === null) return;
      for (const [label, pattern] of FORBIDDEN) {
        const match = pattern.exec(text);
        if (!match) continue;
        const line = text.slice(0, match.index).split("\n").length;
        violations.push(`${relative(repoRoot, path)}:${line} ${label}`);
      }
    }));
  }

  expect(violations.sort()).toEqual([]);
}, 60_000);
