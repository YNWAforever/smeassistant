import { readFile, rename, rm } from "node:fs/promises";
import type { Download } from "@playwright/test";

export async function savePracticePhotoDownload(
  download: Pick<Download, "saveAs">,
  destination: string,
  expectedPhoto: Buffer,
) {
  const stagedPath = `${destination}.part`;
  try {
    await download.saveAs(stagedPath);
    if (!(await readFile(stagedPath)).equals(expectedPhoto)) throw new Error("Unexpected practice photo bytes");
    await rename(stagedPath, destination);
  } catch (error) {
    await rm(stagedPath, { force: true }).catch(() => {});
    throw error;
  }
}
