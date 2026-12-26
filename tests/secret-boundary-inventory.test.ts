import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createSentinels, SENTINEL_NAMES } from "../scripts/secret-boundary-sentinels.mjs";

const roots = ["lib", "app", "components", "scripts"];
const secretLike = /(?:^|_)(?:KEY|SECRET|TOKEN|PASSWORD)(?:_|$)|DATABASE_URL/;
const ignoredDirectories = new Set(["node_modules", ".next", "test", "tests", "fixtures"]);

async function sourceFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || ignoredDirectories.has(entry.name)) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await sourceFiles(path));
    else if (/\.(?:[cm]?[jt]sx?)$/.test(entry.name) && !/\.test\./.test(entry.name)) files.push(path);
  }
  return files;
}

describe("server secret inventory", () => {
  it("covers every secret-looking environment variable read by application or script source", async () => {
    const found = new Set<string>();
    for (const root of roots) {
      for (const file of await sourceFiles(join(process.cwd(), root))) {
        const source = await readFile(file, "utf8");
        for (const match of source.matchAll(/(?:process\.env|\benv)\.([A-Z][A-Z0-9_]*)/g)) {
          const name = match[1];
          if (!name.startsWith("NEXT_PUBLIC_") && secretLike.test(name)) found.add(name);
        }
      }
    }
    expect([...found].filter((name) => !SENTINEL_NAMES.includes(name)).sort()).toEqual([]);
  });

  it("gives every secret a distinct non-empty sentinel", () => {
    const sentinels = createSentinels(() => "fixture-uuid");
    const values = Object.values(sentinels);
    expect(values.every((value) => typeof value === "string" && value.length > 0)).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});
