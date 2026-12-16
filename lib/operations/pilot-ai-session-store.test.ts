import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createPrivateJournalStore,
  verifyPinnedVercelProject,
} from "./pilot-ai-session-store";
import type { PilotAiSessionJournal } from "./pilot-ai-session";

const directories: string[] = [];
const NOW = "2026-12-17T00:00:00.000Z";
const journal: PilotAiSessionJournal = {
  version: 1,
  sessionId: "22222222-2222-4222-8222-222222222222",
  operatorCode: "op-session-01",
  workspaceId: "11111111-1111-4111-8111-111111111111",
  locationSlug: "primary",
  commitSha: "a".repeat(40),
  branch: "codex/studio-reliability-pilot",
  projectId: "prj_testProject123",
  teamId: "team_testTeam123",
  alias: "smeassistant-studio-reliability.vercel.app",
  sourceDeploymentId: "dpl_source",
  budgetId: "test-owner-pilot",
  temporaryDeployments: [],
  status: "prepared",
  createdAt: NOW,
  updatedAt: NOW,
};

function tempDirectory(prefix: string): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

function writePrivateFixture(filePath: string, content: string): void {
  writeFileSync(filePath, content, { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(filePath, 0o600);
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("pinned Vercel project link", () => {
  it("accepts only the exact linked project and team identifiers", () => {
    const directory = tempDirectory("pilot-project-link-");
    mkdirSync(path.join(directory, ".vercel"), { recursive: true });
    writeFileSync(path.join(directory, ".vercel", "project.json"), JSON.stringify({
      projectId: journal.projectId,
      orgId: journal.teamId,
      projectName: "smeassistant",
    }));
    expect(() => verifyPinnedVercelProject(directory, journal.projectId, journal.teamId)).not.toThrow();
    expect(() => verifyPinnedVercelProject(directory, "prj_otherProject", journal.teamId))
      .toThrow("project_link_mismatch");
    expect(() => verifyPinnedVercelProject(directory, journal.projectId, "team_otherTeam"))
      .toThrow("project_link_mismatch");
    writeFileSync(path.join(directory, ".vercel", "project.json"), "not-json");
    expect(() => verifyPinnedVercelProject(directory, journal.projectId, journal.teamId))
      .toThrow("project_link_mismatch");
  });
});

describe("private operator journal store", () => {
  it("rejects relative paths, repository paths and .git locations before writing", () => {
    const repository = tempDirectory("pilot-journal-repo-");
    const outside = tempDirectory("pilot-journal-private-");
    expect(() => createPrivateJournalStore({
      filePath: "journal.json", repositoryRoot: repository, mode: "create",
    })).toThrow("journal_path_must_be_absolute");
    expect(() => createPrivateJournalStore({
      filePath: path.join(repository, "journal.json"), repositoryRoot: repository, mode: "create",
    })).toThrow("journal_inside_repository");
    expect(() => createPrivateJournalStore({
      filePath: path.join(outside, ".git", "journal.json"), repositoryRoot: repository, mode: "create",
    })).toThrow("journal_inside_repository");
  });

  it("writes atomically with private permissions and preserves immutable session identity", async () => {
    const repository = tempDirectory("pilot-journal-repo-");
    const outside = tempDirectory("pilot-journal-private-");
    const filePath = path.join(outside, "nested", "session.json");
    const store = createPrivateJournalStore({
      filePath, repositoryRoot: repository, mode: "create",
    });
    await store.write(journal);
    expect(store.read()).toEqual(journal);
    expect(readFileSync(filePath, "utf8")).toContain('"sessionId"');
    if (process.platform !== "win32") {
      expect(statSync(filePath).mode & 0o077).toBe(0);
      expect(statSync(path.dirname(filePath)).mode & 0o077).toBe(0);
    }
    const active: PilotAiSessionJournal = {
      ...journal,
      status: "active",
      temporaryDeployments: [{ id: "dpl_temp1", url: "https://temp1.vercel.app" }],
      updatedAt: "2026-12-17T00:01:00.000Z",
    };
    await store.write(active);
    expect(store.read()).toEqual(active);
    await expect(store.write({ ...active, sessionId: "33333333-3333-4333-8333-333333333333" }))
      .rejects.toThrow("journal_changed");
    expect(store.read()).toEqual(active);
  });

  it("refuses to overwrite an existing create-mode journal and validates read inputs", async () => {
    const repository = tempDirectory("pilot-journal-repo-");
    const outside = tempDirectory("pilot-journal-private-");
    const filePath = path.join(outside, "session.json");
    const create = createPrivateJournalStore({ filePath, repositoryRoot: repository, mode: "create" });
    writePrivateFixture(filePath, "{}");
    await expect(create.write(journal)).rejects.toThrow("journal_already_exists");
    expect(() => createPrivateJournalStore({ filePath, repositoryRoot: repository, mode: "create" }))
      .toThrow("journal_already_exists");

    const invalidPath = path.join(outside, "invalid.json");
    writePrivateFixture(invalidPath, "{}");
    expect(() => createPrivateJournalStore({
      filePath: invalidPath, repositoryRoot: repository, mode: "existing",
    })).toThrow("journal_invalid");
    writePrivateFixture(invalidPath, JSON.stringify(journal));
    const existing = createPrivateJournalStore({ filePath: invalidPath, repositoryRoot: repository, mode: "existing" });
    expect(existing.read()).toEqual(journal);
  });

  it("refuses an existing-mode journal whose identity changed on disk before update", async () => {
    const repository = tempDirectory("pilot-journal-repo-");
    const outside = tempDirectory("pilot-journal-private-");
    const filePath = path.join(outside, "session.json");
    writePrivateFixture(filePath, JSON.stringify(journal));
    const update = createPrivateJournalStore({
      filePath,
      repositoryRoot: repository,
      mode: "existing",
      expected: {
        sessionId: journal.sessionId,
        sourceDeploymentId: journal.sourceDeploymentId,
        alias: journal.alias,
        createdAt: journal.createdAt,
      },
    });
    writePrivateFixture(filePath, JSON.stringify({ ...journal, sourceDeploymentId: "dpl_other" }));
    await expect(update.write({ ...journal, status: "restored" })).rejects.toThrow("journal_changed");
  });
});
