import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PackError, packFileName, packRecoveryAdvice, renderPack, writePilotPack, type PackMetadata } from "../scripts/report/pack";
import { parseIsoWeek } from "../scripts/report/week";

const WEEK = parseIsoWeek("2026-W47");
const META: PackMetadata = {
  cohort: "pilot-1",
  week: WEEK,
  asOf: "2026-11-22T15:59:59.999999Z",
  generatedAt: new Date("2026-11-23T00:00:00.000Z"),
  target: { host: "ep-fixture.aws.neon.tech", database: "sme_neon_it_fixture", port: 55432 },
};

const REPORT = "PILOT WEEK 2026-W47\nGate: 12 / 40\n";

describe("renderPack", () => {
  it("carries the cohort, week boundary, as-of, target and the gate wording", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("# Pilot decision pack — pilot-1 — 2026-W47");
    expect(pack).toContain("| Cohort | `pilot-1` |");
    expect(pack).toContain("| As of | 2026-11-22T15:59:59.999999Z |");
    expect(pack).toContain("| Cutoff status | Week-close report |");
    expect(pack).toContain("database `sme_neon_it_fixture` on host `ep-fixture.aws.neon.tech`, port `55432`");
    expect(pack).toContain("40 of the first 100 eligible");
    expect(pack).toContain("had ownership verified by OAuth or staff assignment, and reached day 30");
    expect(pack).toContain("different task at least 168 hours after the first and before day 30");
    expect(pack).toContain("evidence of the owner role and exact version approval at delivery time");
    expect(pack).toContain("The selected denominator and the four main exclusion rows account for all enrolments through the cutoff.");
    expect(pack).toContain("The three indented onboarding and ownership counts break down their parent row.");
    expect(pack).toContain("PILOT WEEK 2026-W47");
    // The reproduction block must name the environment, never a credential.
    expect(pack).toContain('DATABASE_URL="$DATABASE_URL"');
    expect(pack).not.toMatch(/postgres(ql)?:\/\//);
    expect(pack).not.toMatch(/\b[^\s`]+:[^\s`]+@/);
    expect(pack).toContain(`tstzrange('${WEEK.start.toISOString()}'::timestamptz, '${WEEK.end.toISOString()}'::timestamptz, '[)')`);
    expect(pack).toContain("Compare `week_activity` with Activity during the named week");
    expect(pack).toContain("Add `selected` to the four counts in `exclusions` to reconcile `enrolled_total`.");
  });

  it("states the limits of the pack and keeps the original report available", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("does not measure opens, clicks or reads");
    expect(pack).toContain("not a causal claim");
    expect(pack).toContain("Keep this dated report as the record of the original read");
  });

  it("gives the exact rerun command and explains which fields can change", () => {
    const pack = renderPack(META, REPORT);
    expect(pack).toContain("## Rerun at the same cutoff");
    expect(pack).toContain("Enrolment status, opt-ins and matching tasks reflect the database at read time");
    const replay = "corepack pnpm report:pilot --week 2026-W47 --as-of 2026-11-22T15:59:59.999999Z --cohort pilot-1 --target-port 55432";
    const bash = /```bash\n([\s\S]*?)\n```/.exec(pack)?.[1];
    const powershell = /```powershell\n([\s\S]*?)\n```/.exec(pack)?.[1];
    expect(bash).toContain(replay);
    expect(powershell).toContain(replay);
    expect(powershell).toContain("$env:VALUE_REPORT_HOST = 'ep-fixture.aws.neon.tech'");
    expect(powershell).toContain("$env:VALUE_REPORT_DATABASE = 'sme_neon_it_fixture'");
    expect(powershell).toContain("} finally {\n    $env:VALUE_REPORT_HOST = $reportHost\n    $env:VALUE_REPORT_DATABASE = $reportDatabase");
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

  it("keeps earlier and later snapshots separate from the week-close pack", async () => {
    const earlier = { ...META, asOf: "2026-11-22T23:59:59.999998+08:00" };
    const later = { ...META, asOf: "2026-11-22T16:00:00.000Z" };
    const earlyPath = await writePilotPack(directory, earlier, "EARLIER");
    const latePath = await writePilotPack(directory, later, "LATER");
    const weeklyPath = await writePilotPack(directory, META, REPORT);
    expect(earlyPath).toBe(join(directory, "pilot-pilot-1-2026-W47-as-of-2026-11-22T15-59-59.999998Z.md"));
    expect(latePath).toBe(join(directory, "pilot-pilot-1-2026-W47-as-of-2026-11-22T16-00-00.000Z.md"));
    expect(await readFile(earlyPath, "utf8")).toContain("| Cutoff status | Snapshot before week close |");
    expect(await readFile(latePath, "utf8")).toContain("| Cutoff status | Snapshot after week close |");
    await writePilotPack(directory, earlier, "CORRECTED SNAPSHOT", { force: true });
    expect(await readFile(weeklyPath, "utf8")).toBe(renderPack(META, REPORT));
    expect(await readdir(directory)).toHaveLength(3);
    expect(packFileName(META.cohort, WEEK, "2026-11-23T00:00:00.000000+08:00")).toBe(packFileName(META.cohort, WEEK, later.asOf));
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

  it("publishes one complete pack when two writers race for the same week", async () => {
    const inputs = [REPORT, "A second report for the same week\n"];
    const results = await Promise.allSettled(inputs.map(text => writePilotPack(directory, META, text)));
    const winner = results.findIndex(result => result.status === "fulfilled");
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[1 - winner]).toMatchObject({ status: "rejected", reason: { category: "exists" } });
    const filename = packFileName(META.cohort, WEEK);
    expect(await readFile(join(directory, filename), "utf8")).toBe(renderPack(META, inputs[winner]!));
    expect(await readdir(directory)).toEqual([filename]);
  });

  it.each([false, true])("leaves the final path intact after a partial write fails (force=%s)", async force => {
    const filename = packFileName(META.cohort, WEEK);
    const path = join(directory, filename);
    if (force) await writePilotPack(directory, META, REPORT);
    const partialWrite: typeof writeFile = async (staged, data, options) => {
      await writeFile(staged, String(data).slice(0, 40), options);
      if (force) expect(await readFile(path, "utf8")).toBe(renderPack(META, REPORT));
      else await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      throw Object.assign(new Error("simulated full disk"), { code: "ENOSPC" });
    };
    const failure = await writePilotPack(directory, META, "CORRECTED", { force }, { stat, writeFile: partialWrite })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PackError);
    expect(failure).toMatchObject({ category: "write_failed" });
    expect(packRecoveryAdvice(failure as PackError)).toBe("Free space in the pack directory or choose a directory with available space.");
    expect(await readdir(directory)).toEqual(force ? [filename] : []);
    if (force) expect(await readFile(path, "utf8")).toBe(renderPack(META, REPORT));
    await writePilotPack(directory, META, "CORRECTED", { force });
    expect(await readFile(path, "utf8")).toBe(renderPack(META, "CORRECTED"));
  });

  it("refuses a directory that does not exist instead of creating one", async () => {
    await expect(writePilotPack(join(directory, "missing"), META, REPORT)).rejects.toMatchObject({ category: "directory_missing" });
  });

  it("distinguishes a directory access failure from a missing directory", async () => {
    const inaccessibleStat: typeof stat = async () => {
      throw Object.assign(new Error("private filesystem diagnostic"), { code: "EACCES", syscall: "stat" });
    };
    const failure = await writePilotPack(directory, META, REPORT, {}, { stat: inaccessibleStat, writeFile })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PackError);
    expect(failure).toMatchObject({ category: "write_failed" });
    expect(packRecoveryAdvice(failure as PackError)).toBe("Check write access to the pack directory or choose another directory.");
    expect(await readdir(directory)).toEqual([]);
  });

  it("recommends a filesystem that supports atomic publication when a hard link fails", async () => {
    const failure = await writePilotPack(directory, META, REPORT, {}, {
      stat,
      writeFile,
      async link() {
        throw Object.assign(new Error("private filesystem diagnostic"), { code: "ENOTSUP", syscall: "link" });
      },
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(PackError);
    expect(failure).toMatchObject({ category: "write_failed" });
    expect(packRecoveryAdvice(failure as PackError)).toBe("Choose a writable directory on a local filesystem that supports hard links.");
    expect(await readdir(directory)).toEqual([]);
  });

  it("requires a directory when the destination is a regular file", async () => {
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
