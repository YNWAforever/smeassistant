import { constants } from "node:fs";
import { copyFile, lstat, mkdtemp, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Download } from "@playwright/test";

export function confirmPracticeTextDownload(
  download: Pick<Download, "url" | "suggestedFilename" | "path">,
  origin: string,
  directory: string,
  isClosing: () => boolean,
  onSettled?: () => void,
): Promise<string | null> | null {
  const url = URL.parse(download.url());
  const filename = download.suggestedFilename();
  if (url?.protocol !== "blob:" || url.origin !== origin || !/^(review-response|social-post)-v[1-9]\d*\.md$/.test(filename)) return null;

  return download.path().then(async path => {
    if (isClosing()) return null;
    if (dirname(path) !== directory) throw new Error("Unexpected practice download directory");
    const file = await lstat(path);
    if (!file.isFile() || file.size === 0) throw new Error("Practice download has no readable file content");
    const browserBytes = await readFile(path);
    if (browserBytes.length !== file.size) throw new Error("Practice download changed during the file check");
    if (isClosing()) return null;
    // Two tasks or retries can export the same versioned filename in one session.
    const exportDirectory = await mkdtemp(join(directory, "approved-text-"));
    const savedPath = join(exportDirectory, filename);
    try {
      await copyFile(path, savedPath, constants.COPYFILE_EXCL);
      if (!(await readFile(savedPath)).equals(browserBytes)) throw new Error("Named practice copy does not match Chromium’s file");
      return savedPath;
    } catch (error) {
      // The launcher also removes the session directory at teardown.
      await rm(exportDirectory, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined);
      throw error;
    }
  }).then(savedPath => {
    onSettled?.();
    if (!savedPath || isClosing()) return null;
    console.log(`Practice text saved: ${filename}\n  ${savedPath}`);
    return savedPath;
  }, () => {
    onSettled?.();
    if (!isClosing()) console.error(`Practice text save failed for ${filename}. Try 下載文字檔 again.`);
    return null;
  });
}
