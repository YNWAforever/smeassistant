import { randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  parsePilotAiSessionJournal,
  type PilotAiSessionJournal,
} from "./pilot-ai-session";

export const PILOT_AI_SESSION_MAX_FILE_BYTES = 64 * 1024;
const MAX_PROJECT_LINK_BYTES = 16 * 1024;

function lstatOrNull(filePath: string) {
  try { return lstatSync(filePath); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function isInside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

function resolveOutsideRepository(filePath: string, repositoryRoot: string): string {
  if (!path.isAbsolute(filePath)) throw new Error("journal_path_must_be_absolute");
  const absolute = path.resolve(filePath);
  const direct = lstatOrNull(absolute);
  if (direct?.isSymbolicLink()) throw new Error("journal_not_private_file");
  let existing = absolute;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    tail.unshift(path.basename(existing));
    existing = parent;
  }
  let canonicalExisting: string;
  try { canonicalExisting = realpathSync(existing); } catch { throw new Error("journal_path_invalid"); }
  const canonical = tail.length > 0 ? path.resolve(canonicalExisting, ...tail) : canonicalExisting;
  const canonicalRepository = realpathSync(path.resolve(repositoryRoot));
  if (isInside(canonicalRepository, canonical)
      || canonical.split(path.sep).some(segment => segment.toLowerCase() === ".git")) {
    throw new Error("journal_inside_repository");
  }
  for (let directory = path.dirname(canonical);;) {
    if (lstatOrNull(path.join(directory, ".git"))) throw new Error("journal_inside_repository");
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return canonical;
}

function assertPrivateFile(filePath: string): void {
  const stat = lstatOrNull(filePath);
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) throw new Error("journal_not_private_file");
  if (stat.size > PILOT_AI_SESSION_MAX_FILE_BYTES) throw new Error("journal_too_large");
  if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) throw new Error("journal_permissions_too_wide");
}

function writeAtomicPrivateFile(filePath: string, content: string): void {
  const directory = path.dirname(filePath);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${path.basename(filePath)}.${randomUUID()}.tmp`);
  let descriptor: number | undefined;
  try {
    descriptor = openSync(temporary, "wx", 0o600);
    writeFileSync(descriptor, content, "utf8");
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    if (process.platform !== "win32") chmodSync(temporary, 0o600);
    renameSync(temporary, filePath);
    if (process.platform !== "win32") chmodSync(filePath, 0o600);
  } catch {
    if (descriptor !== undefined) {
      try { closeSync(descriptor); } catch { /* best-effort close */ }
    }
    try { unlinkSync(temporary); } catch { /* target may not exist */ }
    throw new Error("journal_write_failed");
  }
}

export function verifyPinnedVercelProject(
  projectDirectory: string,
  expectedProjectId: string,
  expectedTeamId: string,
): void {
  try {
    const projectFile = path.join(realpathSync(path.resolve(projectDirectory)), ".vercel", "project.json");
    const stat = lstatOrNull(projectFile);
    if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_PROJECT_LINK_BYTES) {
      throw new Error("project_link_mismatch");
    }
    const parsed: unknown = JSON.parse(readFileSync(projectFile, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("project_link_mismatch");
    const record = parsed as Record<string, unknown>;
    if (record.projectId !== expectedProjectId || record.orgId !== expectedTeamId) {
      throw new Error("project_link_mismatch");
    }
  } catch {
    throw new Error("project_link_mismatch");
  }
}

export interface PrivateJournalStore {
  readonly filePath: string;
  read(): PilotAiSessionJournal;
  write(journal: PilotAiSessionJournal): Promise<void>;
}

export function createPrivateJournalStore(input: {
  filePath: string;
  repositoryRoot: string;
  mode: "create" | "existing";
  expected?: Pick<PilotAiSessionJournal, "sessionId" | "sourceDeploymentId" | "alias" | "createdAt">;
}): PrivateJournalStore {
  const filePath = resolveOutsideRepository(input.filePath, input.repositoryRoot);
  let baseline: Pick<PilotAiSessionJournal, "sessionId" | "sourceDeploymentId" | "alias" | "createdAt"> | undefined =
    input.expected;

  const parseFile = (): PilotAiSessionJournal => {
    const canonical = resolveOutsideRepository(filePath, input.repositoryRoot);
    assertPrivateFile(canonical);
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(canonical, "utf8")); } catch { throw new Error("journal_invalid"); }
    const validated = parsePilotAiSessionJournal(parsed);
    if (!validated.ok) throw new Error("journal_invalid");
    return validated.value;
  };

  if (input.mode === "existing") {
    const initial = parseFile();
    if (baseline && (initial.sessionId !== baseline.sessionId
        || initial.sourceDeploymentId !== baseline.sourceDeploymentId
        || initial.alias !== baseline.alias || initial.createdAt !== baseline.createdAt)) {
      throw new Error("journal_changed");
    }
    baseline ??= {
      sessionId: initial.sessionId,
      sourceDeploymentId: initial.sourceDeploymentId,
      alias: initial.alias,
      createdAt: initial.createdAt,
    };
  } else if (lstatOrNull(filePath)) {
    throw new Error("journal_already_exists");
  }

  return {
    filePath,
    read() {
      return parseFile();
    },
    async write(journal) {
      const validated = parsePilotAiSessionJournal(journal);
      if (!validated.ok) throw new Error("journal_invalid");
      const canonical = resolveOutsideRepository(filePath, input.repositoryRoot);
      const identity = {
        sessionId: validated.value.sessionId,
        sourceDeploymentId: validated.value.sourceDeploymentId,
        alias: validated.value.alias,
        createdAt: validated.value.createdAt,
      };
      if (!baseline) {
        if (lstatOrNull(canonical)) throw new Error("journal_already_exists");
        baseline = identity;
      } else {
        if (identity.sessionId !== baseline.sessionId
            || identity.sourceDeploymentId !== baseline.sourceDeploymentId
            || identity.alias !== baseline.alias || identity.createdAt !== baseline.createdAt) {
          throw new Error("journal_changed");
        }
        assertPrivateFile(canonical);
        const current = parseFile();
        if (current.sessionId !== baseline.sessionId || current.sourceDeploymentId !== baseline.sourceDeploymentId
            || current.alias !== baseline.alias || current.createdAt !== baseline.createdAt) {
          throw new Error("journal_changed");
        }
      }
      const serialized = `${JSON.stringify(validated.value, null, 2)}\n`;
      if (Buffer.byteLength(serialized, "utf8") > PILOT_AI_SESSION_MAX_FILE_BYTES) {
        throw new Error("journal_too_large");
      }
      writeAtomicPrivateFile(canonical, serialized);
    },
  };
}
