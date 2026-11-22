import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PackError, packFileName, renderPack, writePilotPack, type PackMetadata } from "../scripts/report/pack";
import { parseIsoWeek } from "../scripts/report/week";

const WEEK = parseIsoWeek("2026-W47");
const META: PackMetadata = {
  cohort: "pilot-1",
  week: WEEK,
  asOf: new Date("2026-11-22T15:59:59.999Z"),
  generatedAt: new Date("2026-11-23T00:00:00.000Z"),
  target: { host: "ep-fixture.aws.neon.tech", database: "sme_neon_it_fixture" },
};

const REPORT = "PILOT WEEK 2026-W47\nGate: 12 / 40\n";

describe("renderPack", () => {
  it("carries the cohort, week boundary, as-of, target and the gate wording", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("# Pilot decision pack — pilot-1 — 2026-W47");
    expect(pack).toContain("| Cohort | `pilot-1` |");
    expect(pack).toContain("| As of | 2026-11-22T15:59:59.999Z |");
    expect(pack).toContain("database `sme_neon_it_fixture` on host `ep-fixture.aws.neon.tech`");
    expect(pack).toContain("40 of the first 100 matured");
    expect(pack).toContain("PILOT WEEK 2026-W47");
    // The reproduction block must name the environment, never a credential.
    expect(pack).toContain('DATABASE_URL="$DATABASE_URL"');
    expect(pack).not.toMatch(/postgres(ql)?:\/\//);
    expect(pack).not.toMatch(/@/);
  });

  it("states what the pack does not claim, so the meeting cannot over-read it", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("does not measure opens, clicks or reads");
    expect(pack).toContain("not a causal claim");
    expect(pack).toContain("the query wins");
  });

  it("says the exact reproduce command for this week and as-of", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("corepack pnpm report:pilot --week 2026-W47 --as-of 2026-11-22T15:59:59.999Z");
  });
});

describe("writePilotPack", () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "pilot-pack-")); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it("writes one file named for the cohort and week, with the rendered body", async () => {
    expect(packFileName("pilot-1", WEEK)).toBe("pilot-pilot-1-2026-W47.md");
    const path = await writePilotPack(directory, META, REPORT);
    expect(path).toBe(join(directory, "pilot-pilot-1-2026-W47.md"));
    expect(await readFile(path, "utf8")).toContain("# Pilot decision pack — pilot-1 — 2026-W47");
  });

  it("refuses to replace an existing pack, because a decision artifact must not change", async () => {
    const path = await writePilotPack(directory, META, REPORT);
    await expect(writePilotPack(directory, META, "EDITED\n")).rejects.toBeInstanceOf(PackError);
    await expect(writePilotPack(directory, META, "EDITED\n")).rejects.toMatchObject({ category: "exists" });
    // The first write survives untouched.
    expect(await readFile(path, "utf8")).toContain("PILOT WEEK 2026-W47");
  });

  it("replaces only when the operator forces it", async () => {
    const path = await writePilotPack(directory, META, REPORT);
    await writePilotPack(directory, META, "CORRECTED\n", { force: true });
    expect(await readFile(path, "utf8")).toContain("CORRECTED");
  });

  it("refuses a directory that does not exist instead of creating one", async () => {
    await expect(writePilotPack(join(directory, "missing"), META, REPORT)).rejects.toMatchObject({ category: "directory_missing" });
  });

  it("reports a non-EEXIST write failure instead of claiming success", async () => {
    const path = join(directory, "file-not-dir");
    await writeFile(path, "x");
    await expect(
      writePilotPack(path, META, REPORT),
    ).rejects.toMatchObject({ category: "directory_missing" });
  });

  it("uses the injected clock for 'Generated' so an archived pack keeps its date", async () => {
    const path = await writePilotPack(directory, META, REPORT, { generatedAt: new Date("2026-12-01T00:00:00.000Z") });
    expect(await readFile(path, "utf8")).toContain("| Generated | 2026-12-01T00:00:00.000Z |");
  });
});
