import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every environment variable the server code reads directly must be documented
 * in `.env.example`. This is a deploy-readiness guard, not a style rule: a
 * hosted deployment can only be configured with names the operator can see,
 * and Phase 21's private storage already depended on two undocumented ones.
 *
 * The scan covers direct `process.env.KEY` reads in runtime code. Values that
 * reach the app through injected env objects are out of its reach by design;
 * this test's job is the common leak path, not a proof of completeness.
 */
const ROOTS = ["lib", "app"];
const ROOT_FILES = ["proxy.ts", "next.config.ts"];
/** Platform-provided or deliberately inert names. */
const ALLOWED = new Set([
  // Supplied by the runtime, never configured by hand.
  "NODE_ENV",
  "VERCEL_URL",
  // Read only by a test file's stub; staff access fails closed regardless.
  "FIMMICK_STAFF_EMAILS",
]);

function runtimeFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return runtimeFiles(path);
    if (!/\.(ts|tsx)$/.test(name) || /\.test\.(ts|tsx)$/.test(name)) return [];
    return [path];
  });
}

function documentedKeys(): Set<string> {
  const text = readFileSync(".env.example", "utf8");
  const keys = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*#?\s*([A-Z][A-Z0-9_]*)=/.exec(line);
    if (match) keys.add(match[1]!);
  }
  return keys;
}

describe("environment documentation", () => {
  it("documents every variable the runtime reads directly", () => {
    const documented = documentedKeys();
    const files = [...ROOTS.flatMap(runtimeFiles), ...ROOT_FILES];
    const missing = new Map<string, string[]>();
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) {
        const key = match[1]!;
        if (documented.has(key) || ALLOWED.has(key)) continue;
        const name = relative(".", file);
        missing.set(key, [...(missing.get(key) ?? []), name]);
      }
    }
    expect([...missing].map(([key, where]) => `${key} (${where.join(", ")})`)).toEqual([]);
  });

  it("keeps the storage and test-identity names documented after this guard was added", () => {
    const documented = documentedKeys();
    for (const key of ["BLOB_READ_WRITE_TOKEN", "BLOB_STORE_ID", "SME_TEST_IDENTITY", "SME_TEST_IDENTITY_URL", "SME_TEST_IDENTITY_SECRET"]) {
      expect(documented, key).toContain(key);
    }
  });
});
