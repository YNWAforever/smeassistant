import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { savePracticePhotoDownload } from "./practice-photo-download";

const photo = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const download = (bytes: Buffer) => ({ saveAs: (path: string) => writeFile(path, bytes) });
let directory: string;
let destination: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "kinnso-photo-save-test-"));
  destination = join(directory, "練習雞飯相.jpg");
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("clears a truncated first download and publishes a complete retry", async () => {
  await expect(savePracticePhotoDownload(download(photo.subarray(0, 2)), destination, photo))
    .rejects.toThrow("Unexpected practice photo bytes");
  expect(await readdir(directory)).toEqual([]);

  await savePracticePhotoDownload(download(photo), destination, photo);
  expect(await readFile(destination)).toEqual(photo);
  expect(await readdir(directory)).toEqual(["練習雞飯相.jpg"]);
});

it("preserves the earlier file if a repeated download changes bytes without changing size", async () => {
  await savePracticePhotoDownload(download(photo), destination, photo);
  const changed = Buffer.from([0xff, 0xd8, 0x00, 0xd9]);
  await expect(savePracticePhotoDownload(download(changed), destination, photo)).rejects.toThrow("Unexpected practice photo bytes");
  expect(await readFile(destination)).toEqual(photo);
  expect(await readdir(directory)).toEqual(["練習雞飯相.jpg"]);
});
