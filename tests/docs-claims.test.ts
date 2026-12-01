import { readFile, readdir } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { expect, it } from "vitest";

/**
 * The operator documents state how many public probes `launch:check` runs. The
 * probe list lives in a plain ESM script, so this reads the real list instead
 * of trusting the number that was copied into prose. Adding or removing a probe
 * then fails here rather than leaving the runbook wrong.
 */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));

async function probeCount(): Promise<number> {
  const modulePath = resolve(repoRoot, "scripts/launch-check.mjs");
  // Computed specifier: the script is plain ESM with no declaration file.
  const loaded = await import(pathToFileURL(modulePath).href) as {
    buildProbes: (origin: string, options?: { expectClosedBilling?: boolean }) => { name: string }[];
  };
  const probes = loaded.buildProbes("http://localhost:1", { expectClosedBilling: true });
  const names = probes.map(probe => probe.name);
  expect(new Set(names).size).toBe(names.length);
  return probes.length;
}

it("keeps the documented public-probe count equal to the script's", async () => {
  const count = await probeCount();
  expect(count).toBeGreaterThan(10);

  const guide = await readFile(resolve(repoRoot, "docs/operations/pilot-observation-log.md"), "utf8");
  expect(guide).toContain(`runs ${count} public launch probes`);

  const roadmap = await readFile(resolve(repoRoot, "docs/implementation/owner-platform-v1/ROADMAP-NEXT.md"), "utf8");
  expect(roadmap).toContain(`for ${count} public probes`);

  const launch = await readFile(resolve(repoRoot, "docs/implementation/owner-platform-v1/PHASE-22-LAUNCH.md"), "utf8");
  const handoff = launch.split("## Current handoff")[1].split("\n## ")[0];
  expect(handoff).toContain(`${count} public probes`);
});

it("keeps the recorded migration count and latest file equal to the folder's", async () => {
  const files = (await readdir(resolve(repoRoot, "neon/migrations")))
    .filter(name => /^\d{4}_.*\.sql$/.test(name))
    .sort();
  expect(files.length).toBeGreaterThan(20);
  const latest = files.at(-1)!;
  expect(latest).toMatch(/^0031_/);

  const launch = await readFile(resolve(repoRoot, "docs/implementation/owner-platform-v1/PHASE-22-LAUNCH.md"), "utf8");
  const regression = launch.split("### 25 November regression")[1]?.split("\n### ")[0] ?? "";
  expect(regression).toContain(`Applied ${files.length} migrations through \`${latest.slice(0, 4)}\``);
  const architecture = await readFile(resolve(repoRoot, "docs/integration/ARCHITECTURE.md"), "utf8");
  expect(architecture).toContain(`${files.length} migrations through \`${latest.slice(0, 4)}\``);
});

// Documents that tell an operator which command to run. Dated phase reports are
// deliberately excluded: they quote the commands of their own time.
const RUNBOOKS = [
  "docs/operations/pilot-readiness.md",
  "docs/operations/ops-checks.md",
  "docs/operations/pilot-observation-log.md",
  "docs/operations/weekly-task-email.md",
  "docs/ux/owner-weekly-pilot.md",
  "docs/ux/pocket-agents-n8n.md",
  "docs/implementation/owner-platform-v1/ROADMAP-NEXT.md",
  "docs/implementation/owner-platform-v1/PHASE-22-LAUNCH.md",
  "docs/implementation/owner-platform-v1/RELEASE-EVIDENCE-TEMPLATE.md",
];
const PACKAGE_VERBS = new Set(["install", "exec", "add", "dlx", "run", "publish", "-r"]);

it("only names package scripts the runbooks can actually run", async () => {
  const pkg = JSON.parse(await readFile(resolve(repoRoot, "package.json"), "utf8")) as { scripts: Record<string, string> };
  const unknown: string[] = [];
  let referenced = 0;

  for (const doc of RUNBOOKS) {
    const path = resolve(repoRoot, doc);
    const text = await readFile(path, "utf8");
    for (const match of text.matchAll(/pnpm(?: --silent)? ([A-Za-z0-9:_-]+)/g)) {
      const token = match[1]!;
      if (/^\d/.test(token)) continue; // "pnpm 9.12.0"
      referenced += 1;
      if (!(token in pkg.scripts) && !PACKAGE_VERBS.has(token)) unknown.push(`${relative(repoRoot, path)}: pnpm ${token}`);
    }
  }

  expect(referenced).toBeGreaterThan(20);
  expect(unknown).toEqual([]);
});

it("keeps the readiness brief's figures backed by the launch record", async () => {
  const brief = await readFile(resolve(repoRoot, "docs/operations/pilot-readiness.md"), "utf8");
  const launch = await readFile(resolve(repoRoot, "docs/implementation/owner-platform-v1/PHASE-22-LAUNCH.md"), "utf8");
  const units = "application tests|media tests|package tests|migrations|tables|columns|public probes|public artifacts|measured routes|modified|untracked";
  const claims = [...brief.matchAll(new RegExp(`\\b([\\d,.]+) (?:${units})\\b`, "g"))].map(match => match[1]!);

  expect(claims.length).toBeGreaterThanOrEqual(8);
  for (const figure of new Set(claims)) {
    expect(launch, `the launch record never states ${figure}`).toContain(figure);
  }
});

it("keeps the legacy playbook marked historical so a new reader is not misdirected", async () => {
  const claude = await readFile(resolve(repoRoot, "CLAUDE.md"), "utf8");

  expect(claude).toContain("**Historical.** Part B records how the integration was built");
  expect(claude).toContain("1.3.6 Migration workflow — historical, superseded");
  expect(claude).toContain("neon/migrations/NNNN_<snake>.sql");

  // The banner must come before the playbook itself, or a reader meets the
  // retired Supabase steps first.
  const banner = claude.indexOf("**Historical.** Part B records how the integration was built");
  const firstPhase = claude.indexOf("## Phase 0 — Discovery");
  expect(banner).toBeGreaterThan(0);
  expect(firstPhase).toBeGreaterThan(banner);
});