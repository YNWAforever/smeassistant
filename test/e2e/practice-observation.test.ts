import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeObservationTemplate } from "./practice-observation";

const faults = vi.hoisted(() => ({ fullDisk: false, noLinks: false }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    writeFile: (async (path, contents, options) => {
      if (faults.fullDisk) {
        await fs.writeFile(path, "partial worksheet", options);
        throw Object.assign(new Error("Injected disk failure"), { code: "ENOSPC" });
      }
      return fs.writeFile(path, contents, options);
    }) satisfies typeof fs.writeFile,
    link: (async (existing, target) => {
      if (faults.noLinks) throw Object.assign(new Error("Injected filesystem restriction"), { code: "ENOTSUP" });
      return fs.link(existing, target);
    }) satisfies typeof fs.link,
  };
});

let folder: string;
beforeEach(async () => {
  faults.fullDisk = false;
  faults.noLinks = false;
  folder = await mkdtemp(join(tmpdir(), "kinnso-worksheet-test-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

describe("practice observation worksheet", () => {
  it("writes the local prompts and leaves participant fields blank", async () => {
    const path = join(folder, "錦汶館 練習.md");
    expect(await writeObservationTemplate(path)).toBe(path);
    const text = await readFile(path, "utf8");
    expect([...text.matchAll(/^## (.+)$/gm)].map(match => match[1])).toEqual([
      "Session header", "Hesitation rows", "Task milestones", "Session footer",
      "Start the local practice", "Practice prompts and timing", "Rules", "End the local practice",
      // The recovery rule rides with the record: whoever fills a late worksheet
      // needs to see what an estimate has to be marked as.
      "If the record was not written the same day",
    ]);
    expect(text.split("\n")[2]).toContain("[Consent and task prompts](#practice-prompts-and-timing)");
    expect(text).toContain("| How Today was reached | | `opened for the owner` in local practice");
    expect(text).toContain("| Cohort week | local practice | |");
    expect(text).toContain("| Consent to observe | | yes / no");
    expect(text).toContain("| Milestone | Elapsed or outcome | Delivery method and version | What to look for in practice |");
    expect(text).toContain("mark **Photo uploaded** `unfinished` and **Photo usage rights confirmed** `not reached`");
    expect(text).toContain("If the review task was skipped, mark its rows `not shown`.");
    expect(text).toContain("| Approved caption delivered | | | **已複製");
    expect(text).toContain("[Conditional controls](#conditional-controls)");
    const conditional = text.split("### Conditional controls\n")[1]?.split("\n## ")[0];
    expect(conditional).toContain("Mark `unknown` if you lost sight of the screen");
    expect(conditional).toContain("| Caption, **下載文字檔** after Copy cannot use the clipboard | | | |");
    expect(conditional).toContain("| Review reply, **下載文字檔** after Copy cannot use the clipboard | | | |");
    expect(conditional).toContain("| Review reply, **安全載入最新狀態** after a save could not be confirmed | | | |");
    expect(text).toContain("| Independent progress during photo and caption | |");
    expect(text).toContain("| Independent progress during review reply | |");
    expect(text).toContain("Enter `none before help` if help came before any milestone.");
    expect(text).toContain("record that delivery and keep the earlier hint in the footer.");
    expect(text).toContain("**Practice ending**");
    expect(text).toContain("Mark the milestone `unfinished` if the owner had yet to complete it.");
    expect(text).toContain("including a successful Copy before a text download.");
    expect(text).not.toContain("## After ten sessions");
    expect(await readdir(folder)).toEqual(["錦汶館 練習.md"]);
  });

  it("clears a partial staging write and retries the original filename", async () => {
    const path = join(folder, "practice.md");
    faults.fullDisk = true;
    await expect(writeObservationTemplate(path)).rejects.toThrow("Free some space and retry");
    expect(await readdir(folder)).toEqual([]);
    faults.fullDisk = false;
    expect(await writeObservationTemplate(path)).toBe(path);
    expect(await readFile(path, "utf8")).toContain("## End the local practice");
  });

  it("allows exactly one concurrent save and keeps the completed worksheet", async () => {
    const path = join(folder, "shared.md");
    const attempts = await Promise.allSettled([writeObservationTemplate(path), writeObservationTemplate(path)]);
    expect(attempts.filter(attempt => attempt.status === "fulfilled")).toStrictEqual([{ status: "fulfilled", value: path }]);
    expect(attempts.find(attempt => attempt.status === "rejected")).toMatchObject({ reason: { message: expect.stringContaining("already exists") } });
    expect(await readFile(path, "utf8")).toContain("## End the local practice");
    expect(await readdir(folder)).toEqual(["shared.md"]);
  });

  it("preserves an existing record even on a drive without hard links", async () => {
    const path = join(folder, "record.md");
    const record = "已填寫的練習紀錄\n";
    await writeFile(path, record, "utf8");
    faults.noLinks = true;
    await expect(writeObservationTemplate(path)).rejects.toThrow("already exists");
    expect(await readFile(path, "utf8")).toBe(record);
    const other = join(folder, "another.md");
    await expect(writeObservationTemplate(other)).resolves.toBe(other);
    expect(await readFile(other, "utf8")).toContain("## Session footer");
    expect((await readdir(folder)).sort()).toEqual(["another.md", "record.md"]);
  });

  it("names the missing-folder recovery without creating directories", async () => {
    await expect(writeObservationTemplate(join(folder, "missing", "practice.md"))).rejects.toThrow("Choose an existing folder");
    expect(await readdir(folder)).toEqual([]);
  });
});
