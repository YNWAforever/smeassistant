import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The operator-facing documents are read during a live session: the runbook,
 * the facilitator guide and the launch evidence send the reader from one
 * section to another. A renamed heading silently turns those links into dead
 * ends, so the same roots are checked here. Folder links and GitHub line
 * anchors (`#L42`) are valid targets; only a missing path or a missing
 * heading anchor is a problem.
 */
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const ROOTS = ["docs/operations", "docs/ux", "docs/implementation/owner-platform-v1"];
const LINE_ANCHOR = /^L\d+$/;

interface Problem {
  page: string;
  link: string;
  reason: string;
}

const slug = (heading: string) => heading.trim().toLowerCase()
  .replace(/[^\p{L}\p{N}\s-]/gu, "")
  .replaceAll(" ", "-");

function anchorsOf(text: string): Set<string> {
  const withoutFences = text.replace(/```[\s\S]*?```/g, "");
  const seen = new Map<string, number>();
  const anchors = new Set<string>();
  for (const match of withoutFences.matchAll(/^#{1,6} (.+)$/gm)) {
    const base = slug(match[1]!);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    anchors.add(count === 1 ? base : `${base}-${count - 1}`);
  }
  return anchors;
}

async function checkLinks(pages: { path: string; text: string }[]): Promise<Problem[]> {
  const problems: Problem[] = [];
  for (const page of pages) {
    const own = anchorsOf(page.text);
    for (const match of page.text.matchAll(/\]\(([^)\s]+)\)/g)) {
      const link = match[1]!;
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link)) continue;
      if (link.startsWith("/")) continue;
      const [pathPart, fragment] = link.split("#");
      if (!pathPart) {
        if (fragment && !LINE_ANCHOR.test(fragment) && !own.has(fragment)) {
          problems.push({ page: page.path, link, reason: `missing anchor #${fragment}` });
        }
        continue;
      }
      const target = resolve(dirname(page.path), decodeURIComponent(pathPart));
      const info = await stat(target).catch(() => null);
      if (!info) {
        problems.push({ page: page.path, link, reason: "missing file or folder" });
        continue;
      }
      if (info.isDirectory() || !fragment || LINE_ANCHOR.test(fragment)) continue;
      if (!anchorsOf(await readFile(target, "utf8")).has(fragment)) {
        problems.push({ page: page.path, link, reason: `missing anchor #${fragment}` });
      }
    }
  }
  return problems;
}

async function operatorPages(): Promise<{ path: string; text: string }[]> {
  const pages: { path: string; text: string }[] = [];
  for (const root of ROOTS) {
    const directory = resolve(repoRoot, root);
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const path = join(directory, entry.name);
      pages.push({ path, text: await readFile(path, "utf8") });
    }
  }
  // The architecture file carries the repository-guard table and links into
  // the same documents, so its references are checked with theirs.
  for (const name of ["ARCHITECTURE.md"]) {
    const path = resolve(repoRoot, name);
    const text = await readFile(path, "utf8").catch(() => null);
    if (text) pages.push({ path, text });
  }
  return pages;
}

it("keeps every link in the operator documents resolvable", async () => {
  const pages = await operatorPages();
  expect(pages.length).toBeGreaterThan(50);
  const problems = await checkLinks(pages);
  expect(problems.map(problem => `${relative(repoRoot, problem.page)}: ${problem.link} (${problem.reason})`)).toEqual([]);
});

describe("link checking rules", () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), "kinnso-doc-links-"));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it("accepts a file, a folder, a heading anchor and a GitHub line anchor", async () => {
    await mkdir(join(folder, "guide"));
    await writeFile(join(folder, "guide", "README.md"), "# Record the staff send (G1)\n", "utf8");
    await writeFile(join(folder, "owner.md"), [
      "# Owner page",
      "[guide](guide/README.md#record-the-staff-send-g1)",
      "[folder](guide/)",
      "[folder without slash](guide)",
      "[line](guide/README.md#L12)",
      "[self](#owner-page)",
      "[external](https://example.com/page#section)",
      "[mail](mailto:owner@example.test)",
      "[site](/zh-HK/pricing)",
    ].join("\n"), "utf8");

    expect(await checkLinks([{ path: join(folder, "owner.md"), text: await readFile(join(folder, "owner.md"), "utf8") }]))
      .toEqual([]);
  });

  it.each([
    ["missing file", "[gone](missing.md)", "missing file or folder"],
    ["missing folder", "[gone](missing/)", "missing file or folder"],
    ["renamed heading", "[send](guide/README.md#record-the-send-g1)", "missing anchor #record-the-send-g1"],
    ["local anchor", "[gone](#record-g2)", "missing anchor #record-g2"],
  ])("reports %s", async (_name, markdown, reason) => {
    await mkdir(join(folder, "guide"));
    await writeFile(join(folder, "guide", "README.md"), "# Record the staff send (G1)\n", "utf8");
    const page = join(folder, "owner.md");
    await writeFile(page, `# Owner page\n${markdown}\n`, "utf8");

    const problems = await checkLinks([{ path: page, text: await readFile(page, "utf8") }]);
    expect(problems).toEqual([{ page, link: markdown.slice(markdown.indexOf("(") + 1, -1), reason }]);
  });

  it("ignores headings inside fenced code blocks", async () => {
    const page = join(folder, "page.md");
    const text = ["# Real heading", "```sh", "# not a heading", "```", "[real](#real-heading)", "[code](#not-a-heading)"].join("\n");
    await writeFile(page, text, "utf8");
    expect(await checkLinks([{ path: page, text }])).toEqual([
      { page, link: "#not-a-heading", reason: "missing anchor #not-a-heading" },
    ]);
  });
});
