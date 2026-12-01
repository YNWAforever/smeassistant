import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { confirmPracticeTextDownload } from "./practice-text-download";

const { bytes, copyFile, lstat, mkdtemp, readFile, rm } = vi.hoisted(() => {
  const bytes = Buffer.from("多謝你嘅評價！\n", "utf8");
  return {
    bytes,
    copyFile: vi.fn<(source: string, destination: string, mode: number) => Promise<void>>(async () => {}),
    lstat: vi.fn(async (_path: string): Promise<{ isFile(): boolean; size: number }> => ({ isFile: () => true, size: bytes.length })),
    mkdtemp: vi.fn(async (prefix: string) => `${prefix}fixture`),
    readFile: vi.fn(async (_path: string) => bytes),
    rm: vi.fn(async (_path: string, _options: object) => {}),
  };
});
vi.mock("node:fs/promises", () => ({ copyFile, lstat, mkdtemp, readFile, rm }));

const origin = "http://localhost:3100";
const directory = resolve("fixture-downloads");

function download(filename: string, url = `blob:${origin}/fixture`) {
  return { url: () => url, suggestedFilename: () => filename, path: vi.fn<() => Promise<string>>() };
}

afterEach(() => {
  copyFile.mockReset();
  lstat.mockReset();
  mkdtemp.mockReset();
  readFile.mockReset();
  rm.mockReset();
  vi.restoreAllMocks();
});

it("names the failed version and confirms a retry only after the file is readable", async () => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const first = download("review-response-v2.md");
  const retry = download("review-response-v2.md");
  const path = join(directory, "fixture-file");
  first.path.mockResolvedValue(path);
  retry.path.mockResolvedValue(path);
  copyFile.mockRejectedValueOnce(new Error("could not save named file"));
  await expect(confirmPracticeTextDownload(first, origin, directory, () => false)).resolves.toBeNull();
  expect(failure).toHaveBeenCalledExactlyOnceWith("Practice text save failed for review-response-v2.md. Try 下載文字檔 again.");
  expect(success).not.toHaveBeenCalled();
  const savedPath = join(directory, "approved-text-fixture", "review-response-v2.md");
  await expect(confirmPracticeTextDownload(retry, origin, directory, () => false)).resolves.toBe(savedPath);
  expect(readFile).toHaveBeenCalledWith(path);
  expect(readFile).toHaveBeenLastCalledWith(savedPath);
  expect(copyFile).toHaveBeenLastCalledWith(path, savedPath, expect.any(Number));
  expect(success).toHaveBeenCalledExactlyOnceWith(`Practice text saved: review-response-v2.md\n  ${savedPath}`);
});

it.each(["truncated", "same-size corruption"] as const)("rejects a named copy with %s and lets the same version retry", async variant => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const first = download("review-response-v2.md");
  const retry = download("review-response-v2.md");
  first.path.mockResolvedValue(join(directory, "first"));
  retry.path.mockResolvedValue(join(directory, "retry"));
  const damaged = Buffer.from(bytes);
  damaged[0] = damaged[0]! ^ 1;
  readFile.mockResolvedValueOnce(bytes).mockResolvedValueOnce(variant === "truncated" ? bytes.subarray(0, -1) : damaged);
  const failedDirectory = join(directory, "approved-text-failed");
  mkdtemp.mockResolvedValueOnce(failedDirectory);

  await expect(confirmPracticeTextDownload(first, origin, directory, () => false)).resolves.toBeNull();
  expect(rm).toHaveBeenCalledExactlyOnceWith(failedDirectory, expect.objectContaining({ recursive: true, force: true }));
  expect(failure).toHaveBeenCalledExactlyOnceWith("Practice text save failed for review-response-v2.md. Try 下載文字檔 again.");
  expect(success).not.toHaveBeenCalled();

  const savedPath = join(directory, "approved-text-fixture", "review-response-v2.md");
  await expect(confirmPracticeTextDownload(retry, origin, directory, () => false)).resolves.toBe(savedPath);
  expect(readFile).toHaveBeenLastCalledWith(savedPath);
  expect(rm).toHaveBeenCalledTimes(1);
  expect(success).toHaveBeenCalledExactlyOnceWith(`Practice text saved: review-response-v2.md\n  ${savedPath}`);
});

it("ignores unrelated downloads and rejects files outside the session folder", async () => {
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const outside = download("social-post-v2.md");
  outside.path.mockResolvedValue(resolve("another-folder", "file"));
  const invalidName = download("account.txt");
  const foreign = download("social-post-v2.md", "blob:https://outside.invalid/id");
  const invalidUrl = download("social-post-v2.md", "invalid URL");
  for (const item of [invalidName, foreign, invalidUrl]) {
    expect(confirmPracticeTextDownload(item, origin, directory, () => false)).toBeNull();
    expect(item.path).not.toHaveBeenCalled();
  }
  await expect(confirmPracticeTextDownload(outside, origin, directory, () => false)).resolves.toBeNull();
  expect(readFile).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledExactlyOnceWith("Practice text save failed for social-post-v2.md. Try 下載文字檔 again.");
});

it.each([
  { isFile: () => true, size: 0 },
  { isFile: () => false, size: 24 },
])("rejects an empty or non-regular file even when the path is readable", async (info) => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const item = download("social-post-v2.md");
  const path = join(directory, "file");
  item.path.mockResolvedValue(path);
  lstat.mockResolvedValueOnce(info);
  await expect(confirmPracticeTextDownload(item, origin, directory, () => false)).resolves.toBeNull();
  expect(success).not.toHaveBeenCalled();
  expect(failure).toHaveBeenCalledExactlyOnceWith("Practice text save failed for social-post-v2.md. Try 下載文字檔 again.");
});

it("suppresses the save cue if Chromium starts closing during the file check", async () => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const item = download("social-post-v2.md");
  item.path.mockResolvedValue(join(directory, "file"));
  const checking = Promise.withResolvers<void>();
  const checked = Promise.withResolvers<void>();
  readFile.mockImplementationOnce(async () => {
    checking.resolve();
    await checked.promise;
    return bytes;
  });
  let closing = false;
  const confirmation = confirmPracticeTextDownload(item, origin, directory, () => closing);
  await checking.promise;
  closing = true;
  checked.resolve();
  await expect(confirmation).resolves.toBeNull();
  expect(success).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
});

it("waits for the named copy and suppresses its cue if practice ends before it finishes", async () => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const item = download("social-post-v2.md");
  item.path.mockResolvedValue(join(directory, "file"));
  const copying = Promise.withResolvers<void>();
  const copied = Promise.withResolvers<void>();
  copyFile.mockImplementationOnce(() => {
    copying.resolve();
    return copied.promise;
  });
  let closing = false;
  const confirmation = confirmPracticeTextDownload(item, origin, directory, () => closing);
  await copying.promise;
  expect(success).not.toHaveBeenCalled();
  closing = true;
  copied.resolve();
  await expect(confirmation).resolves.toBeNull();
  expect(success).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
});

it("removes the pending download before its saved or failed cue is printed", async () => {
  const pending = new Set<string>();
  const success = vi.spyOn(console, "log").mockImplementation(() => { expect(pending.size).toBe(0); });
  const failure = vi.spyOn(console, "error").mockImplementation(() => { expect(pending.size).toBe(0); });
  const first = download("social-post-v2.md");
  const retry = download("review-response-v1.md");
  first.path.mockResolvedValue(join(directory, "first"));
  retry.path.mockRejectedValue(new Error("Chromium disconnected"));
  for (const item of [first, retry]) {
    const confirmation = confirmPracticeTextDownload(item, origin, directory, () => false, () => {
      pending.delete(item.suggestedFilename());
    });
    pending.add(item.suggestedFilename());
    await confirmation;
    expect(pending.size).toBe(0);
  }
  expect(success).toHaveBeenCalledOnce();
  expect(failure).toHaveBeenCalledOnce();
});

it("suppresses save and retry cues after Chromium starts closing", async () => {
  const success = vi.spyOn(console, "log").mockImplementation(() => {});
  const failure = vi.spyOn(console, "error").mockImplementation(() => {});
  const finished = download("social-post-v2.md");
  finished.path.mockResolvedValue(join(directory, "file"));
  const canceled = download("review-response-v2.md");
  canceled.path.mockRejectedValue(new Error("browser closed"));
  await expect(confirmPracticeTextDownload(finished, origin, directory, () => true)).resolves.toBeNull();
  await expect(confirmPracticeTextDownload(canceled, origin, directory, () => true)).resolves.toBeNull();
  expect(success).not.toHaveBeenCalled();
  expect(failure).not.toHaveBeenCalled();
});
