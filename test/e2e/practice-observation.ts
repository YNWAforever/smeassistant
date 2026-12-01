import { constants } from "node:fs";
import { copyFile, link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const guidePath = new URL("../../docs/operations/pilot-observation-log.md", import.meta.url);
const guideHeadings = ["Start the local practice", "Practice prompts and timing", "Rules"];
const recordHeadings = ["Session header", "Hesitation rows", "Task milestones", "Session footer"];
const cleanupHeading = "End the local practice";
const worksheetHeadings = [...recordHeadings, ...guideHeadings, cleanupHeading];
const guideOrder = [...guideHeadings, ...recordHeadings, cleanupHeading, "After ten sessions"];

function errorCode(error: unknown): string | undefined {
  return error instanceof Error ? (error as NodeJS.ErrnoException).code : undefined;
}

async function publishWorksheet(staged: string, path: string) {
  try {
    // Publish the complete file and let the filesystem arbitrate concurrent saves.
    await link(staged, path);
  } catch (error) {
    if (!["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "EPERM"].includes(errorCode(error) ?? "")) throw error;
    // Some removable or synced drives cannot hard-link. Keep no-overwrite there.
    await copyFile(staged, path, constants.COPYFILE_EXCL);
  }
}

export async function writeObservationTemplate(destination: string): Promise<string> {
  const guide = (await readFile(guidePath, "utf8")).replace(/\r\n/g, "\n");
  const positions = guideOrder.map(heading => guide.indexOf(`\n## ${heading}\n`));
  const invalidSection = positions.findIndex((position, index) => position < 0 || (index > 0 && position <= positions[index - 1]));
  if (invalidSection !== -1) {
    throw new Error(`The facilitator guide needs the section “${guideOrder[invalidSection]}” in its expected position.`);
  }
  const session = worksheetHeadings.map(heading => {
    const index = guideOrder.indexOf(heading);
    return guide.slice(positions[index], positions[index + 1]).trim();
  }).join("\n\n");
  const worksheet = session.replace(/^\| Cohort week \| \| [^|]+ \|$/m, "| Cohort week | local practice | |");
  if (worksheet === session) throw new Error("The facilitator worksheet is missing its cohort field.");
  const shortcuts = "[Start the local practice](#start-the-local-practice) · [Consent and task prompts](#practice-prompts-and-timing) · [End the local practice](#end-the-local-practice)";

  const path = resolve(destination);
  let stagingDirectory: string | undefined;
  try {
    stagingDirectory = await mkdtemp(join(dirname(path), ".kinnso-observation-"));
    const staged = join(stagingDirectory, "worksheet.md");
    await writeFile(staged, `# Kinnso local practice worksheet\n\n${shortcuts}\n\n${worksheet}\n`, {
      encoding: "utf8", flag: "wx", mode: 0o600, flush: true,
    });
    await publishWorksheet(staged, path);
  } catch (error) {
    const code = errorCode(error);
    if (code === "EEXIST") throw new Error("The observation file already exists. Open it or choose a new filename.");
    if (code === "ENOENT" || code === "ENOTDIR") throw new Error("Choose an existing folder for the observation worksheet.");
    if (code === "EACCES" || code === "EPERM" || code === "EROFS") throw new Error("Choose a folder you can write to for the observation worksheet.");
    throw new Error(`Could not save the blank observation worksheet${code === "ENOSPC" ? ". Free some space and retry" : ""}.`, { cause: error });
  } finally {
    if (stagingDirectory) {
      await rm(stagingDirectory, { recursive: true, force: true, maxRetries: 2 }).catch(() => {
        console.error(`Could not remove the temporary worksheet folder:\n  ${stagingDirectory}`);
      });
    }
  }
  return path;
}
