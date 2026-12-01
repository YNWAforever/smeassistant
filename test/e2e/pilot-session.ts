import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium, type Browser, type Download, type Page } from "@playwright/test";
import { imageSize } from "image-size";
import { weeklyWeekLabel } from "../../lib/mail/weekly-schedule";
import { main as runLaunchCheck } from "../../scripts/launch-check.mjs";
import { startBlobServer } from "./blob-server";
import { cleanupFixtures, FixtureCleanupError } from "./fixture-cleanup";
import { POSTGRES_FIXTURE_IMAGE } from "../integration/neon-database";
import { acceptanceNextCli, AcceptanceEnvFileError, assertNoAcceptanceEnvFiles, DevelopmentServerConflictError, sql, startEnvironment, type AcceptanceEnvironment } from "./environment";
import { expect, signIn, waitForPageReady } from "./fixtures";
import { checkPilotWeeklyPreference } from "./pilot-weekly-preference";
import { pendingPracticeDownloadMessage, practiceEndOutcome, waitForPracticeEnd, watchPracticeTerminal, type PracticeTerminalEndReason } from "./practice-end";
import { writeObservationTemplate } from "./practice-observation";
import { savePracticePhotoDownload } from "./practice-photo-download";
import { confirmPracticeTextDownload } from "./practice-text-download";
import { checkWorksheetFile, formatWorksheetReport } from "./practice-worksheet";
import { sessionReadyLine, sessionWindowLine } from "./practice-time";
import { formatTallyReport, tallyWorksheetDirectory } from "./practice-tally";
import { assertLocalOrigin } from "./safety";
import { seedMerchant, setPilotRestaurant, type MerchantSeed } from "./seed";

const mobileViewport = { width: 375, height: 812 };
const practiceBrowserProxy = "http://127.0.0.1:9";
const practicePhotoName = "練習雞飯相.jpg";
const practicePhotoPath = fileURLToPath(new URL(`./practice/${practicePhotoName}`, import.meta.url));
const fimmickEditorUrl = "https://aip.fimmick.com/zh-HK/agents/ai-image-editor-PRO-multi-photo";
const practicePhotoAlt = "一碟海南雞飯";
const practiceEditorStyles = `
  body { margin: 0; font: 1rem/1.55 system-ui, sans-serif; color: #211d18; background: #fffaf2; }
  main { box-sizing: border-box; max-width: 36rem; margin-inline: auto; padding: 1.25rem; }
  h1 { margin: 0; font-size: 1.5rem; }
  img { display: block; width: 100%; height: auto; border-radius: 0.75rem; }
  a[download] { display: inline-flex; align-items: center; min-height: 44px; padding-inline: 1rem; border-radius: 0.5rem; background: #fc9a46; color: #211d18; font-weight: 600; }
  a:focus-visible { outline: 3px solid #211d18; outline-offset: 3px; }
`;
const practiceEditorStyleHash = createHash("sha256").update(practiceEditorStyles).digest("base64");
const photoHandoff = (photoUrl: string) => ({
  contentType: "text/html; charset=utf-8",
  headers: {
    "cache-control": "no-store",
    "content-security-policy": `default-src 'none'; img-src data:; style-src 'sha256-${practiceEditorStyleHash}'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`,
    "x-content-type-options": "nosniff",
  },
  body: `<!doctype html>
<html lang="zh-HK">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>相片編輯練習</title>
<style>${practiceEditorStyles}</style>
<main>
  <h1>相片編輯練習</h1>
  <p>呢個係 Kinnso 本機練習。你可以用呢張雞飯相當係已經執好嘅相。</p>
  <img src="${photoUrl}" alt="${practicePhotoAlt}" width="960" height="720">
  <p><a href="${photoUrl}" download="${practicePhotoName}">下載練習相</a></p>
  <p>下載之後，關閉呢個分頁，返去原本嘅 Kinnso 分頁，將張相上載返舖頭。</p>
</main>
</html>`,
});

/**
 * The local dev server compiles each route on first visit, and a cold page can
 * sit blank for minutes while the rest of the app stays fast — measured in
 * practice, where an unvisited report route took minutes and then answered in
 * 0.18 s. Warm the path the owner will click before the handoff cue so no first
 * click looks broken. Each page waits at most 90 s and the whole pass is
 * capped; a slow page is reported, never allowed to hold the session.
 */
async function warmSessionPages(page: Page, urls: string[], budgetMs = 240_000) {
  const startedAt = Date.now();
  const failed: string[] = [];
  let warmed = 0;
  for (const url of urls) {
    if (Date.now() - startedAt > budgetMs) {
      failed.push(`${url} (budget reached)`);
      continue;
    }
    try {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 90_000 });
      if (response && response.status() >= 400) failed.push(`${url} (${response.status()})`);
      else warmed += 1;
    } catch {
      failed.push(url);
    }
  }
  if (failed.length > 0) {
    console.log(
      `Warmed ${warmed} of ${urls.length} session pages. Still cold: ${failed.join(", ")}. Reload one of those once before handover if it stays blank.`,
    );
    return;
  }
  console.log(`Warmed ${warmed} session pages before handover.`);
}

async function checkPracticePhotoPreview(page: Page) {
  const preview = page.getByRole("img", { name: practicePhotoAlt, exact: true });
  const download = page.getByRole("link", { name: "下載練習相", exact: true });
  await expect(preview).toBeInViewport();
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => ({
    width: image.naturalWidth, height: image.naturalHeight,
  }))).toEqual({ width: 960, height: 720 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "The practice editor should fit without horizontal scrolling").toBe(true);
  await expect(download).toBeInViewport();
  expect(await preview.getAttribute("src") === await download.getAttribute("href"), "The preview and download should use the same JPEG").toBe(true);
}

async function clickPracticePhotoDownload(page: Page, photoUrl: string): Promise<Download> {
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 10_000 }),
    page.getByRole("link", { name: "下載練習相", exact: true }).click({ timeout: 10_000 }),
  ]);
  if (!isPracticePhotoDownload(download, photoUrl)) throw new Error("Unexpected practice photo download");
  return download;
}

function isPracticePhotoDownload(download: Download, photoUrl: string): boolean {
  return download.url() === photoUrl && download.suggestedFilename() === practicePhotoName;
}

const reviewReply = "多謝你嚟食飯同留言！好開心你鍾意我哋嘅雞飯。";
const editedReviewReply = "多謝你特登留言！見到你鍾意我哋嘅雞飯，我哋好開心。";
const caption = "今日同大家分享舖頭嘅一張相。你又最鍾意影啲咩？";
const laterObjective = "下星期介紹午市雞飯";
const laterCaption = "同大家分享一碟雞飯。你最想睇我哋分享邊款午市菜式？";
const editedCaption = "同大家分享今日嘅雞飯相。多謝你哋一路支持！";
const photoDescription = "一碟雞飯";
const textOnlyCaption = "今日同大家打個招呼。你最近有咩想同我哋分享？";
const reviewSummary = "有客人留言話鍾意你哋嘅雞飯，寫段回覆多謝佢。";

function practiceDraft(messages: unknown) {
  const prompt: unknown = Array.isArray(messages) ? messages[0]?.content : undefined;
  if (typeof prompt !== "string") return;
  const agent = prompt.match(/\(prompt (social_post|review_reply)@[^)\n]+\)$/)?.[1];
  const common = { acceptance_criteria: [], warnings: [], facts_used: [], facts_needed: [] };
  if (agent === "review_reply") {
    return { ...common, title: "雞飯評論回覆", body: reviewReply };
  }
  if (agent === "social_post") {
    const evidence = prompt.match(/\n-----BEGIN UNTRUSTED EVIDENCE-----\n([\s\S]*?)\n-----END UNTRUSTED EVIDENCE-----\n/)?.[1];
    if (!evidence) return;
    let data: { owner_objective?: unknown; provided_inputs?: { text_only?: unknown; alt_text?: unknown } } | null;
    try {
      data = JSON.parse(evidence);
    } catch {
      return;
    }
    const inputs = data?.provided_inputs;
    if (inputs?.text_only === true) {
      return { ...common, title: "舖頭帖文", body: textOnlyCaption };
    }
    const altText = typeof inputs?.alt_text === "string" ? inputs.alt_text : null;
    return { ...common, title: "舖頭相片帖文", body: data?.owner_objective === laterObjective ? laterCaption : caption, alt_text: altText };
  }
}

function waitForDelivery(page: Page, versionId: string) {
  return page.waitForResponse(response => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/versions/${versionId}/export`, { timeout: 15_000 });
}

async function approveVersion(page: Page, text: string, verifyInterruptedApproval?: () => Promise<void>) {
  await expect(page.locator("#draft-content")).toHaveValue(text, { timeout: 15_000 });
  const panel = page.locator(".approval-panel");
  const open = panel.getByRole("button", { name: "確認呢一版", exact: true });
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: "確認呢一版", exact: true });
  const viewport = page.viewportSize();
  const confirmationViewport = { width: mobileViewport.width, height: 240 };
  await page.setViewportSize(confirmationViewport);
  try {
    await open.press("Enter");
    await expect.poll(async () => {
      const bounds = await dialog.boundingBox();
      return !!bounds && bounds.y >= 8 && bounds.y + bounds.height <= confirmationViewport.height - 8;
    }, { message: "The version confirmation should fit within a short viewport" }).toBe(true);
    const title = dialog.getByRole("heading", { name: "確認呢一版？", exact: true });
    await expect(title).toBeFocused();
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByText(/只會確認第 2 版/)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(open, "Dismissing approval should return focus to the opener").toBeFocused();
    await page.keyboard.press("Enter");
    await expect(title).toBeFocused();
    await page.keyboard.press("Tab");
    const keepReviewing = dialog.getByRole("button", { name: "繼續審閱", exact: true });
    await expect(keepReviewing).toBeFocused();
    await expect(keepReviewing).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await expect(confirm).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
  } finally {
    if (viewport) await page.setViewportSize(viewport);
  }
  if (verifyInterruptedApproval) {
    await verifyInterruptedApproval();
    await expect(open, "An interrupted approval should return focus to the same version's confirmation").toBeFocused();
    await page.keyboard.press("Enter");
    await confirm.press("Enter");
    await expect(dialog).toHaveCount(0);
  }
  const copy = panel.getByRole("button", { name: "複製", exact: true });
  await expect(copy, "Approving a saved version should move keyboard focus to Copy").toBeFocused();
  await expect(copy).toBeInViewport();
}

async function copyApprovedVersion(page: Page, versionId: string, counted: boolean, activate?: () => Promise<void>) {
  const [receipt] = await Promise.all([
    waitForDelivery(page, versionId),
    activate ? activate() : page.locator(".approval-panel").getByRole("button", { name: "複製", exact: true }).click(),
  ]);
  expect(receipt.request().postDataJSON()).toMatchObject({ mode: "copy" });
  expect(receipt.status()).toBe(200);
  const delivery = await receipt.json() as { counted: boolean; deliveryId: string };
  expect(delivery).toMatchObject({ counted });
  return { receipt, delivery };
}

function downloadButton(page: Page) {
  return page.locator(".approval-panel").getByRole("button", { name: "下載文字檔", exact: true });
}

async function copyWithClipboardDenied(page: Page, versionId: string, counted: boolean, previousClipboard: string) {
  const restoreClipboard = await page.evaluateHandle(() => {
    const writeText = navigator.clipboard.writeText;
    const execCommand = document.execCommand;
    navigator.clipboard.writeText = async () => { throw new DOMException("Practice denial", "NotAllowedError"); };
    document.execCommand = () => false;
    return () => {
      navigator.clipboard.writeText = writeText;
      document.execCommand = execCommand;
    };
  });
  try {
    const copy = page.locator(".approval-panel").getByRole("button", { name: "複製", exact: true });
    await expect(copy).toBeEnabled();
    await copy.focus();
    await copyApprovedVersion(page, versionId, counted, () => page.keyboard.press("Enter"));
    const download = downloadButton(page);
    await expect(download, "A refused clipboard write should focus the approved text download").toBeFocused();
    await expect(download).toBeInViewport();
    await expect(page.locator(".approval-panel").getByText(/^已複製第 \d+ 版$/)).toHaveCount(0);
    await expectClipboard(page, previousClipboard);
  } finally {
    await restoreClipboard.evaluate(restore => restore());
    await restoreClipboard.dispose();
  }
}

async function downloadApprovedVersion(page: Page, versionId: string, filename: string, settleText: (download: Download) => Promise<string | null>) {
  const [download, receipt] = await Promise.all([
    page.waitForEvent("download", { timeout: 15_000 }),
    waitForDelivery(page, versionId),
    page.keyboard.press("Enter"),
  ]);
  expect(receipt.request().postDataJSON()).toMatchObject({ mode: "export" });
  expect(receipt.status()).toBe(200);
  expect(await receipt.json()).toMatchObject({ counted: false });
  expect(download.suggestedFilename()).toBe(filename);
  const path = await settleText(download);
  if (!path) throw new Error("The launcher did not confirm the practice text download");
  expect(basename(path)).toBe(filename);
  const chromiumPath = await download.path();
  expect(dirname(dirname(path)), "The named copy should stay in Chromium's session folder").toBe(dirname(chromiumPath));
  expect((await readFile(path)).equals(await readFile(chromiumPath)), "The named copy should contain the exact bytes from its task tab").toBe(true);
  return path;
}

async function expectClipboard(page: Page, text: string) {
  // Keep unrelated clipboard contents out of assertion output.
  await expect.poll(() => page.evaluate(async expected => (await navigator.clipboard.readText()) === expected, text)).toBe(true);
}

async function submitManualEdit(page: Page, actionId: string) {
  const [response] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/actions/${actionId}/versions`),
    page.locator(".draft-editor-card").getByRole("button", { name: "儲存手動修改為新版本", exact: true }).press("Enter"),
  ]);
  return response;
}

async function enterManualEdit(page: Page, text: string) {
  const field = page.locator("#draft-content");
  const savedText = await field.inputValue();
  await page.locator(".approval-panel").getByRole("button", { name: "改呢一版", exact: true }).press("Enter");
  await expect(field, "Edit this version should focus the selected draft text").toBeFocused();
  await expect(field).toBeInViewport();
  await expect(field).toBeEditable();
  await expect(field).toHaveValue(savedText);
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.insertText(text);
}

async function saveManualEdit(page: Page, text: string, actionId: string): Promise<string> {
  await enterManualEdit(page, text);
  const saved = await submitManualEdit(page, actionId);
  expect(saved.status()).toBe(201);
  const { versionId, versionNo } = await saved.json() as { versionId: string; versionNo: number };
  expect(versionId).toMatch(/^[a-f0-9-]{36}$/);
  const review = page.locator(".approval-panel .review-sheet");
  await expect(review).toContainText(`第 ${versionNo} 版`);
  await expect(review).toContainText(text);
  const heading = review.getByRole("heading");
  await expect(heading, "Saving a manual edit should focus the new version's review sheet").toBeFocused();
  await expect(heading).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(review.getByRole("button", { name: "確認呢一版", exact: true })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  return versionId;
}

async function checkDecisionPack(environment: AcceptanceEnvironment, merchant: MerchantSeed, target: { url: string; database: string }, exercise: () => Promise<void>) {
  const ownerId = sql(environment.db, `select user_id from workspace_members where workspace_id='${merchant.workspaceId}' and role='owner' and accepted_at is not null;`);
  expect(ownerId).toMatch(/^[a-f0-9-]{36}$/);
  const cohort = "practice-browser";
  const execute = promisify(execFile);
  const run = (script: "pilot-enroll" | "pilot", ...args: string[]) => execute(process.execPath, [
    "--require", "./test/e2e/transport-guard.cjs", "--import", "tsx", `scripts/report/${script}.ts`, "--cohort", cohort, ...args,
  ], {
    env: {
      NODE_ENV: "test", SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      DATABASE_URL: target.url, VALUE_REPORT_HOST: "127.0.0.1", VALUE_REPORT_DATABASE: target.database,
    },
    timeout: 30_000,
    windowsHide: true,
  });
  const directory = await mkdtemp(join(tmpdir(), "kinnso-practice-"));
  try {
    const enrolledAt = new Date().toISOString();
    const csv = join(directory, "owners.csv");
    await writeFile(csv, [
      "owner_code,owner_user_id,market,enrolled_at,acquisition_source,onboarding_help,ownership_claim,contact_channel,experiment_order",
      `practice-browser,${ownerId},hk,${enrolledAt},unknown,operator,unknown,in_person,not_run`,
    ].join("\n"), "utf8");
    expect((await run("pilot-enroll", "--file", csv, "--apply")).stdout).toContain("created=1 updated=0 unchanged=0");

    await exercise();
    const asOf = new Date();
    const week = weeklyWeekLabel(asOf);
    const reportArgs = ["--week", week, "--as-of", asOf.toISOString()];
    const { stdout, stderr } = await run("pilot", ...reportArgs, "--pack", directory);
    const cutoff = asOf.toISOString().replaceAll(":", "-");
    const path = join(directory, `pilot-${cohort}-${week}-as-of-${cutoff}.md`);
    expect(stderr).toContain(`pack: ${path}`);
    const pack = await readFile(path, "utf8");
    expect(pack).toContain("| Cutoff status | Snapshot before week close |");
    expect(pack).toContain(stdout.trimEnd());
    expect(pack).not.toContain(ownerId);
    expect(pack).not.toContain("postgresql://");
    expect(stdout).toMatch(/^\s*Selected denominator\s+0\b/m);
    expect(stdout).toMatch(/^\s*Matured \/ not yet matured\s+0 \/ 1\b/m);
    expect(pack).toMatch(/^\s*First delivery before maturity\s+1\/1\b/m);
    const detail = await run("pilot", ...reportArgs, "--json");
    expect(JSON.parse(detail.stdout)).toMatchObject({
      captionPaths: {
        photoBacked: { saved: 0, deliveredExactVersion: 0, deliveredManualEdit: 0 },
        textOnly: { saved: 0, deliveredExactVersion: 0, deliveredManualEdit: 0 },
      },
      earlyCaptionPaths: {
        photoBacked: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 1 },
        textOnly: { saved: 1, deliveredExactVersion: 0, deliveredManualEdit: 0 },
      },
      owners: [expect.objectContaining({
        ownerCode: "practice-browser",
        firstCompletionAt: expect.any(String),
        photoRightsApproved: true,
        photoCaptionDelivered: false,
        photoCaptionEditDelivered: true,
        twoQualifyingDeliveries: false,
        gateSelected: false,
      })],
    });
    const earlyCaptionSection = pack.split("CAPTION PATHS — owners still under 30 days\n")[1]?.split("\n\n")[0];
    expect(earlyCaptionSection).toContain("1 owner. Counts cover partial observation windows");
    expect(earlyCaptionSection).toMatch(/Photo-backed caption\s+1 saved\s+0 delivered generated version, 1 delivered manual edit/);
    expect(earlyCaptionSection).toMatch(/Text-only caption\s+1 saved\s+0 delivered generated version, 0 delivered manual edit/);
    expect(stdout).toMatch(/^\s*Uploaded a photo\s+1\b/m);
    expect(stdout).toMatch(/^\s*Photo rights approved\s+1\b/m);
    expect(stdout).toMatch(/^\s*Saved a photo-backed draft\s+1\b/m);
    expect(stdout).toMatch(/^\s*Then delivered any task\s+1\b/m);
    console.log("Decision pack verified. One photo round trip and zero qualifying seven-day repeats in the disposable practice cohort.");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function checkQueueCursorRecovery(page: Page, queueUrl: string) {
  const firstPage = new URL(queueUrl);
  firstPage.searchParams.set("pageSize", "1");
  firstPage.searchParams.set("q", "Instagram");
  await page.goto(firstPage.href);
  await waitForPageReady(page);
  await page.getByRole("link", { name: "下一頁", exact: true }).press("Enter");
  await expect(page).toHaveURL(url => url.searchParams.has("cursor"));
  const laterPage = new URL(page.url());
  const firstPageLink = page.getByRole("link", { name: "返去第一頁", exact: true });
  await expect(firstPageLink).toBeVisible();

  const location = page.getByRole("combobox", { name: "選擇地點", exact: true });
  await location.press("Enter");
  await page.getByRole("option", { name: "分店", exact: true }).click();
  const branchFirstPage = new URL(firstPage);
  branchFirstPage.searchParams.set("location", "other");
  await expect(page).toHaveURL(branchFirstPage.href);
  const search = page.getByRole("searchbox", { name: "搵待辦", exact: true });
  await expect(search).toHaveValue("Instagram");
  await expect(page.locator(".action-card")).toHaveCount(0);

  laterPage.searchParams.set("location", "other");
  await page.goto(laterPage.href);
  const recovery = page.getByRole("alert").getByRole("link", { name: "返去第一頁", exact: true });
  await expect(recovery).toHaveAttribute("href", `${branchFirstPage.pathname}${branchFirstPage.search}`);
  await recovery.press("Enter");
  await expect(page).toHaveURL(branchFirstPage.href);
  await expect(search).toHaveValue("Instagram");
  await expect(page.locator(".action-card")).toHaveCount(0);
  await waitForPageReady(page);
  await location.press("Enter");
  await page.getByRole("option", { name: "主店", exact: true }).click();
  await expect(page).toHaveURL(firstPage.href);
  await expect(page.getByRole("link", { name: "下一頁", exact: true })).toBeVisible();
  console.log("Changing branch dropped the old page cursor. Recovering a primary-location page link in the other branch kept the search and page size.");
}

async function checkPreviewVersionHandoff(page: Page, queueUrl: string, actionId: string, bookmarkedVersionId: string, selected: {
  id: string;
  number: number;
  body: string;
}) {
  const filteredQueue = new URL(queueUrl);
  filteredQueue.searchParams.set("q", "回覆評論");
  const previewUrl = new URL(filteredQueue);
  previewUrl.searchParams.set("open", actionId);
  previewUrl.searchParams.set("version", bookmarkedVersionId);
  const panel = page.getByRole("complementary", { name: "待辦詳情", exact: true });
  const openFullPage = panel.getByRole("link", { name: "開啟完整頁面", exact: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    await page.goto(previewUrl.href);
    await waitForPageReady(page);
    await expect(openFullPage).toHaveAttribute("href", new RegExp(`&version=${bookmarkedVersionId}$`));
    await panel.getByRole("tab", { name: "紀錄", exact: true }).press("Enter");
    const version = panel.locator(".version-list").getByRole("button", { name: new RegExp(`^第 ${selected.number} 版`) });
    await expect(version).toBeEnabled();
    await version.press("Enter");
    await expect(version).toHaveAttribute("aria-pressed", "true");
    await expect(openFullPage).toHaveAttribute("href", new RegExp(`&version=${selected.id}$`));
    await openFullPage.press("Enter");
    await expect(page, "Opening the selected version should navigate to the full task").toHaveURL(
      url => url.pathname === `${filteredQueue.pathname}/${actionId}` && url.searchParams.get("version") === selected.id,
      { timeout: 30_000 },
    );
    await waitForPageReady(page);
    const savedDraft = page.locator("#draft-content");
    await expect(savedDraft).toHaveValue(selected.body);
    await page.getByRole("tab", { name: "紀錄", exact: true }).press("Enter");
    await expect(page.locator(".version-list").getByRole("button", { name: new RegExp(`^第 ${selected.number} 版`) })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("link", { name: "返回待辦", exact: true }).press("Enter");
    await expect(page).toHaveURL(filteredQueue.href);
    await expect(panel).toHaveCount(0);

    const missing = page.getByTestId("invalid-action-version");
    previewUrl.searchParams.set("version", actionId);
    await page.goto(previewUrl.href);
    await expect(panel.getByTestId("invalid-action-version").getByRole("heading", { level: 2 })).toBeVisible();
    await panel.getByRole("link", { name: "關閉詳情", exact: true }).press("Enter");
    await expect(page).toHaveURL(filteredQueue.href);
    await expect(panel).toHaveCount(0);

    previewUrl.searchParams.set("version", "");
    await page.goto(previewUrl.href);
    await expect(panel.getByTestId("invalid-action-version")).toBeVisible();
    await expect(openFullPage).toHaveAttribute("href", /&version=$/);
    await openFullPage.press("Enter");
    await expect(page, "The full page should keep an explicitly empty version parameter").toHaveURL(
      url => url.pathname === `${filteredQueue.pathname}/${actionId}` && url.searchParams.get("version") === "",
      { timeout: 30_000 },
    );
    await waitForPageReady(page);
    await expect(missing.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(savedDraft).toHaveCount(0);
    await missing.getByRole("link", { name: "返回待辦", exact: true }).press("Enter");
    await expect(page).toHaveURL(filteredQueue.href);
    await expect(page.getByRole("searchbox")).toHaveValue("回覆評論");
    console.log("Opening a task preview full page kept the selected saved version. Both unavailable-version views returned to the filtered queue.");
  } finally {
    await page.setViewportSize(mobileViewport);
  }
}

async function checkSecondaryQueueViews(page: Page, queueUrl: string, actionId: string) {
  const fixPack = new URL(queueUrl);
  fixPack.searchParams.set("location", "other");
  fixPack.searchParams.set("view", "fixpack");
  await page.goto(fixPack.href);
  const drafts = page.getByRole("link", { name: "查看你的草稿", exact: true });
  await expect(drafts).toBeVisible({ timeout: 30_000 });
  await drafts.press("Enter");
  fixPack.searchParams.set("view", "drafts");
  await expect(page).toHaveURL(fixPack.href, { timeout: 30_000 });
  await expect(page.getByRole("combobox", { name: "選擇地點", exact: true })).toHaveText("分店");

  const actionApi = new URL(`/api/actions/${actionId}`, queueUrl);
  const dated = await page.request.patch(actionApi.href, { data: { due_at: new Date().toISOString() } });
  expect(dated.status()).toBe(200);
  try {
    for (const location of ["all", "primary"]) {
      const due = new URL(queueUrl);
      due.searchParams.set("location", location);
      due.searchParams.set("view", "due");
      await page.goto(due.href);
      await waitForPageReady(page);
      const dueTask = page.locator(".compact-action-list").getByRole("link", { name: /^回覆評論/ });
      await dueTask.press("Enter");
      await expect(page).toHaveURL(url => url.pathname === `${due.pathname}/${actionId}` &&
        url.searchParams.get("location") === location, { timeout: 30_000 });
      await page.getByRole("link", { name: "返回待辦", exact: true }).press("Enter");
      await expect(page).toHaveURL(due.href, { timeout: 30_000 });
      await expect(dueTask).toBeVisible();
    }
  } finally {
    const cleared = await page.request.patch(actionApi.href, { data: { due_at: null } });
    expect(cleared.status()).toBe(200);
  }
  console.log("Fimmick drafts kept the secondary branch. Due task links returned to the matching Due view for all locations and the primary shop.");
}

async function checkSession(page: Page, environment: AcceptanceEnvironment, merchant: MerchantSeed, home: string, blobOrigin: string, downloads: {
  photoPath: string;
  photoUrl: string;
  settlePhoto: () => Promise<boolean>;
  settleText: (download: Download) => Promise<string | null>;
}) {
  const nav = page.getByRole("navigation", { name: "工作台", exact: true });
  const tasks = nav.getByRole("link", { name: "待辦", exact: true });
  const queueUrl = `${environment.app}${home}/actions?location=primary`;
  const openQueue = async () => {
    await tasks.click();
    await expect(page).toHaveURL(queueUrl, { timeout: 15_000 });
  };
  const reviewPath = `${home}/actions/${merchant.actionId}?location=primary`;
  const todayReview = page.getByRole("region", { name: "回覆評論", exact: true }).getByRole("link", { name: "開始做", exact: true });
  await expect(todayReview).toHaveAttribute("href", reviewPath);
  await todayReview.press("Enter");
  await expect(page).toHaveURL(`${environment.app}${reviewPath}`, { timeout: 30_000 });
  await waitForPageReady(page);
  const backToTasks = page.getByRole("link", { name: "返回待辦", exact: true });
  await expect(backToTasks).toHaveAttribute("href", `${home}/actions?location=primary`);
  await backToTasks.press("Enter");
  await expect(page).toHaveURL(queueUrl, { timeout: 30_000 });
  await waitForPageReady(page);

  const search = page.getByRole("searchbox");
  await search.fill("回覆評論");
  await search.press("Enter");
  const filteredQueue = new URL(queueUrl);
  filteredQueue.searchParams.set("q", "回覆評論");
  await expect(page).toHaveURL(filteredQueue.href);
  const filteredReview = page.locator(".action-card").locator(`a[href^="${reviewPath}&queue="]`);
  await expect(filteredReview).toHaveCount(1);
  await filteredReview.press("Enter");
  await expect(page).toHaveURL(url => url.pathname === `${home}/actions/${merchant.actionId}` && url.searchParams.has("queue"));
  await page.reload();
  await waitForPageReady(page);
  await backToTasks.press("Enter");
  await expect(page).toHaveURL(filteredQueue.href);
  await expect(search).toHaveValue("回覆評論");
  await expect(page.locator(".action-card").getByRole("heading", { name: "回覆評論", exact: true })).toBeVisible();
  console.log("Back to Tasks preserved the primary location from Today and restored the Cantonese search after reloading a queued task.");

  const clearSearch = page.getByRole("link", { name: "清除篩選", exact: true });
  await expect(clearSearch).toHaveAttribute("href", `${home}/actions?location=primary`);
  await clearSearch.press("Enter");
  await expect(page).toHaveURL(queueUrl);
  await expect(search).toHaveValue("");
  await expect(clearSearch).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(filteredQueue.href);
  await expect(search).toHaveValue("回覆評論");
  await expect(page.locator(".action-card")).toHaveCount(1);
  await expect(filteredReview).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL(queueUrl);
  await expect(search).toHaveValue("");
  await expect(filteredReview).toHaveCount(0);
  console.log("Clearing the Tasks search kept the primary location, and browser Back and Forward restored the matching search and results.");

  const reviewCard = page.locator(".action-card").filter({ has: page.getByRole("heading", { name: "回覆評論", exact: true }) });
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    await reviewCard.getByRole("link", { name: "預覽", exact: true }).click();
    const previewPanel = page.getByRole("complementary", { name: "待辦詳情", exact: true });
    await expect(previewPanel.getByRole("heading", { name: "回覆評論", exact: true })).toBeVisible();
    await search.fill("呢度搵唔到嘅練習待辦");
    await search.press("Enter");
    await expect(page).toHaveURL(url => url.searchParams.get("location") === "primary" &&
      url.searchParams.get("q") === "呢度搵唔到嘅練習待辦" && !url.searchParams.has("open"));
    await expect(previewPanel).toHaveCount(0);
    await expect(page.locator(".action-card")).toHaveCount(0);
    await clearSearch.press("Enter");
    await expect(page).toHaveURL(queueUrl);
    await expect(reviewCard).toBeVisible();
    console.log("A new search closed the desktop task preview, and clearing the empty results returned to the same location.");
  } finally {
    await page.setViewportSize(mobileViewport);
  }

  await page.getByRole("link", { name: "新增", exact: true }).click();
  const createUrl = `${environment.app}${home}/actions/new?location=primary`;
  await expect(page).toHaveURL(createUrl, { timeout: 15_000 });
  await waitForPageReady(page);
  const photoTools = page.getByRole("region", { name: "相片工具", exact: true });
  await expect(photoTools.getByText("整好就喺嗰邊下載，再返嚟呢度上載。", { exact: false })).toBeVisible();
  const editorLink = photoTools.getByRole("link", { name: /^幫舖頭張相執一執/ });
  await expect(editorLink).toHaveAttribute("href", fimmickEditorUrl);
  await expect(editorLink).toHaveAttribute("target", "_blank");
  const [handoff] = await Promise.all([page.waitForEvent("popup"), editorLink.click()]);
  await expect(handoff.getByRole("heading", { name: "相片編輯練習" })).toBeVisible();
  await expect(handoff.locator("main")).toContainText("返去原本嘅 Kinnso 分頁");
  await checkPracticePhotoPreview(handoff);
  console.log("Practice editor displayed the downloadable JPEG at phone width.");
  // A directory occupying the intended filename makes the first local save fail.
  await mkdir(downloads.photoPath);
  try {
    await clickPracticePhotoDownload(handoff, downloads.photoUrl);
    expect(await downloads.settlePhoto()).toBe(false);
  } finally {
    await rmdir(downloads.photoPath);
  }
  await clickPracticePhotoDownload(handoff, downloads.photoUrl);
  await handoff.close();
  expect(await downloads.settlePhoto(), "The practice JPEG should be saved after clicking download again").toBe(true);
  const expectedPhoto = await readFile(practicePhotoPath);
  expect((await readFile(downloads.photoPath)).equals(expectedPhoto)).toBe(true);
  console.log("Practice photo download recovered after a simulated local save failure.");
  await expect(page).toHaveURL(createUrl);

  const movedPhotoPath = `${downloads.photoPath}.moved`;
  await rename(downloads.photoPath, movedPhotoPath);
  try {
    const [reopenedEditor] = await Promise.all([page.waitForEvent("popup"), editorLink.click()]);
    await clickPracticePhotoDownload(reopenedEditor, downloads.photoUrl);
    await reopenedEditor.close();
    expect(await downloads.settlePhoto(), "Downloading again should restore the moved practice JPEG").toBe(true);
    await expect(access(downloads.photoPath), "The named JPEG should exist again after downloading from the reopened editor").resolves.toBeUndefined();
    expect((await readFile(downloads.photoPath)).equals(expectedPhoto)).toBe(true);
  } finally {
    await rm(movedPhotoPath, { force: true });
  }
  console.log("Downloading from the reopened practice editor restored the moved JPEG.");
  await expect(page).toHaveURL(createUrl);
  const assetsUrl = `${environment.app}${home}/business/assets`;
  const uploadLink = photoTools.getByRole("link", { name: "將整好嘅圖上載到舖頭素材庫", exact: true });
  await expect(uploadLink).toHaveAttribute("href", `${home}/business/assets?upload=photo&location=primary`);
  await uploadLink.click();
  await expect(page, "The photo handoff should open Assets for the primary shop").toHaveURL(
    `${assetsUrl}?upload=photo&location=primary`, { timeout: 30_000 });
  await waitForPageReady(page);
  const uploadDialog = page.getByRole("dialog");
  const addAsset = page.getByRole("button", { name: "加相或餐牌", exact: true });
  const photoFileInput = uploadDialog.locator("#asset-file");
  const uploadDescription = uploadDialog.locator("#asset-alt");
  await expect(photoFileInput).toBeFocused();
  await expect(uploadDialog.locator("#asset-location")).toContainText("主店");
  await photoFileInput.setInputFiles(downloads.photoPath);
  await uploadDescription.fill("取消時清除呢段描述");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(`${assetsUrl}?location=primary`);
  await expect(uploadDialog).toHaveCount(0);
  await expect(addAsset).toBeFocused();

  await page.goBack();
  await expect(page).toHaveURL(createUrl);
  await page.goForward();
  await expect(page).toHaveURL(`${assetsUrl}?location=primary`);
  await expect(uploadDialog).toHaveCount(0);
  await page.getByRole("tab", { name: /^已確認/ }).click();
  await expect(page.getByRole("tab", { name: /^已確認/ })).toHaveAttribute("aria-selected", "true");
  await addAsset.press("Enter");
  await expect(photoFileInput).toBeFocused();
  await expect(photoFileInput).toHaveValue("");
  await expect(uploadDescription).toHaveValue("");
  await expect(uploadDialog.locator("#asset-location")).toContainText("主店");
  console.log("Cancelling the photo handoff returned focus to Add photo. Browser history kept the dialog closed, and keyboard reopening used an empty form in the same shop.");
  const shortViewport = { width: mobileViewport.width, height: 390 };
  await page.setViewportSize(shortViewport);
  await expect.poll(async () => {
    const bounds = await uploadDialog.boundingBox();
    return !!bounds && bounds.y >= 8 && bounds.y + bounds.height <= shortViewport.height - 8;
  }, { message: "The photo upload dialog should fit within a short viewport" }).toBe(true);
  await expect(photoFileInput).toBeInViewport({ ratio: 1 });
  const filename = practicePhotoName;
  await photoFileInput.setInputFiles(downloads.photoPath);
  await expect(uploadDescription).toHaveAttribute("maxlength", "500");
  await uploadDescription.fill(photoDescription);
  const uploadButton = uploadDialog.getByRole("button", { name: "上載", exact: true });
  await page.mouse.move(shortViewport.width / 2, shortViewport.height / 2);
  await page.mouse.wheel(0, 500);
  await expect(uploadButton).toBeInViewport({ ratio: 1 });
  // Simulate an expired private URL while the replacement still uses the real signer.
  await page.route(url => url.origin === blobOrigin && decodeURIComponent(url.pathname).endsWith(`/${filename}`),
    route => route.fulfill({ status: 403, headers: { "cache-control": "no-store" } }), { times: 1 });
  const [uploaded, renewed] = await Promise.all([
    Promise.all([
      page.waitForResponse(response => response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/workspaces/${merchant.workspaceId}/assets`),
      uploadButton.click(),
    ]).then(async ([response]) => {
      expect(response.status(), "Practice photo upload").toBe(201);
      await page.setViewportSize(mobileViewport);
      return response;
    }),
    page.waitForResponse(response => response.request().method() === "GET" &&
      new URL(response.url()).pathname.startsWith(`/api/workspaces/${merchant.workspaceId}/assets/`) &&
      new URL(response.url()).pathname.endsWith("/preview"), { timeout: 40_000 }),
  ]);
  console.log("The photo dialog fit a 390 px-high viewport and scrolling reached Upload.");
  const { assetId } = await uploaded.json() as { assetId: string };
  expect(assetId).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page).toHaveURL(`${assetsUrl}?location=primary#asset-${assetId}`);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^全部/ })).toHaveAttribute("aria-selected", "true");
  const uploadedCard = page.locator(`#asset-${assetId}`);
  const heading = uploadedCard.getByRole("heading", { name: filename, exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  const previewPath = `/api/workspaces/${merchant.workspaceId}/assets/${assetId}/preview`;
  expect(new URL(renewed.url()).pathname).toBe(previewPath);
  const previewResponseType = renewed.headers()["content-type"]?.split(";", 1)[0] ?? "unspecified";
  expect(renewed.status(), `Private preview renewal (${previewResponseType})`).toBe(200);
  expect(renewed.headers()["cache-control"]).toBe("no-store");
  const { url: signedPreview } = await renewed.json() as { url: string };
  const previewUrl = new URL(signedPreview);
  expect(previewUrl.origin).toBe(blobOrigin);
  expect(decodeURIComponent(previewUrl.pathname)).toBe(`/workspace-assets/${merchant.workspaceId}/${assetId}/${filename}`);
  const anonymousPreview = await fetch(new URL(previewPath, environment.app), { redirect: "manual" });
  expect(anonymousPreview.status).toBe(401);
  expect(anonymousPreview.headers.get("cache-control")).toBe("no-store");
  expect(await anonymousPreview.json()).toEqual({ error: "unauthenticated" });
  const preview = uploadedCard.getByRole("img", { name: photoDescription, exact: true });
  await expect(preview).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(960);
  console.log("Private photo preview renewed for the exact upload. The same request without a session was rejected.");
  const captionLink = uploadedCard.getByRole("link", { name: "寫一段 Instagram 帖文", exact: true });
  await expect(captionLink).toHaveCount(0);
  const rightsUrl = `${environment.app}/api/workspaces/${merchant.workspaceId}/assets/${assetId}`;
  const reviewAssets = page.getByRole("tab", { name: /^等你確認/ });
  await reviewAssets.click();
  await expect(reviewAssets).toHaveAttribute("aria-selected", "true");
  const confirmRights = uploadedCard.getByRole("button", { name: "確認使用權", exact: true });
  const rightsDescription = uploadedCard.locator(`#alt-${assetId}`);
  const savedPhotoDescription = "一碟雞飯同埋一碗清湯";
  await expect(rightsDescription).toHaveAttribute("maxlength", "500");
  await rightsDescription.fill(savedPhotoDescription);
  const releaseRightsFailure = Promise.withResolvers<void>();
  let rightsRequests = 0;
  let committedRights: { rights_status: string; rights_confirmed_at: string } | undefined;
  await page.route(rightsUrl, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    rightsRequests++;
    if (rightsRequests !== 1) return route.continue();
    try {
      const receipt = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      if (receipt.ok()) committedRights = await receipt.json();
      await releaseRightsFailure.promise;
    } catch {
      // Check the save receipt from the test thread after the browser sees the failure.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  });
  await confirmRights.focus();
  await Promise.all([
    page.waitForEvent("requestfailed", {
      predicate: request => request.method() === "PATCH" && request.url() === rightsUrl,
      timeout: 35_000,
    }),
    (async () => {
      try {
        await Promise.all([
          page.waitForRequest(request => request.method() === "PATCH" && request.url() === rightsUrl, { timeout: 15_000 }),
          page.keyboard.press("Enter"),
        ]);
        await expect(confirmRights).toBeDisabled();
        await expect(confirmRights).toBeFocused();
        await page.keyboard.press("Enter");
      } finally {
        releaseRightsFailure.resolve();
      }
    })(),
  ]);
  const rightsError = uploadedCard.getByRole("alert");
  const rightsErrorText = "未能確認使用權有冇更新。請用返同一個選擇再試。";
  await expect(rightsError).toHaveText(rightsErrorText);
  await expect(confirmRights).toBeFocused();
  await expect(confirmRights).toHaveAccessibleDescription(rightsErrorText);
  await expect(reviewAssets).toHaveAttribute("aria-selected", "true");
  await expect(rightsDescription).toHaveValue(savedPhotoDescription);
  await expect(captionLink).toHaveCount(0);
  const readAssetRights = () => sql(environment.db, `select rights_status, alt_text from assets where id='${assetId}' and workspace_id='${merchant.workspaceId}' and location_id='${merchant.locationId}';`);
  const rightsAuditCount = () => sql(environment.db, `select count(*) from audit_events where entity_id='${assetId}'
    and workspace_id='${merchant.workspaceId}' and event='asset.rights_confirmed';`);
  if (!committedRights) throw new Error("The rights update did not return a receipt before the browser disconnect.");
  expect(committedRights.rights_status).toBe("approved");
  expect(readAssetRights()).toBe(`approved|${savedPhotoDescription}`);
  expect(rightsAuditCount()).toBe("1");
  const [confirmed] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "PATCH" && response.url() === rightsUrl),
    page.keyboard.press("Enter"),
  ]);
  expect(confirmed.status(), `Rights confirmation failed: ${await confirmed.text()}`).toBe(200);
  expect(await confirmed.json()).toMatchObject(committedRights);
  expect(rightsRequests).toBe(2);
  expect(rightsAuditCount()).toBe("1");
  await expect(captionLink, "Confirming usage rights should leave the photo's caption action in view").toBeVisible();
  await expect(page.getByRole("tab", { name: /^全部/ })).toHaveAttribute("aria-selected", "true");
  await expect(uploadedCard.getByRole("button", { name: "重新確認使用權", exact: true })).toBeVisible();
  await expect(heading).toBeFocused();
  await expect(rightsError).toHaveCount(0);
  expect(readAssetRights()).toBe(`approved|${savedPhotoDescription}`);
  console.log("The rights retry recovered the original confirmation time and description, then exposed the caption link with one audit event.");

  const branchUpload = await page.context().newPage();
  try {
    await branchUpload.goto(`${assetsUrl}?upload=photo&location=primary`);
    await waitForPageReady(branchUpload);
    await branchUpload.locator("#asset-location").click();
    await branchUpload.getByRole("option", { name: "分店", exact: true }).click();
    const branchFilename = "分店練習相.jpg";
    const branchDescription = "分店嘅練習相";
    await branchUpload.locator("#asset-alt").fill(branchDescription);
    const fileInput = branchUpload.locator("#asset-file");
    const uploadButton = branchUpload.getByRole("button", { name: "上載", exact: true });
    const fileError = branchUpload.locator("#asset-file-error");
    const uploadUrl = `${environment.app}/api/workspaces/${merchant.workspaceId}/assets`;
    let uploadRequests = 0;
    let firstBranchAssetId: string | undefined;
    const releaseFailedUpload = Promise.withResolvers<void>();
    await branchUpload.route(uploadUrl, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      uploadRequests++;
      if (uploadRequests === 1) {
        await releaseFailedUpload.promise;
        return route.abort("failed");
      }
      if (uploadRequests === 2) return route.fulfill({ status: 415, json: { error: "unsupported_type" } });
      if (uploadRequests === 3) {
        try {
          const receipt = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
          if (receipt.status() === 201) firstBranchAssetId = (await receipt.json()).assetId;
        } catch {
          // The test thread checks whether the local server actually committed.
        } finally {
          await route.abort("failed").catch(() => {});
        }
        return;
      }
      return route.continue();
    });
    for (const [file, message] of [
      [null, "請先選擇檔案。"],
      [{ name: "empty.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(0) }, "檔案冇內容，請揀另一個檔案。"],
      [{ name: "large.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) }, "檔案超過 5 MB 上限。"],
      [{ name: "photo.gif", mimeType: "image/gif", buffer: Buffer.from("test") }, "只接受 JPEG、PNG、WebP 或 PDF。"],
    ] as const) {
      if (file) await fileInput.setInputFiles(file);
      await uploadButton.click();
      await expect(fileError).toHaveText(message);
      await expect(fileInput).toBeFocused();
      await expect(fileInput).toHaveAttribute("aria-invalid", "true");
      await expect(fileInput).toHaveAccessibleDescription(message);
    }
    expect(uploadRequests).toBe(0);
    await fileInput.setInputFiles({ name: branchFilename, mimeType: "image/jpeg", buffer: expectedPhoto });
    await expect(fileError).toHaveCount(0);
    await uploadButton.focus();
    const requesting = branchUpload.waitForRequest(request => request.method() === "POST" && request.url() === uploadUrl, { timeout: 10_000 });
    try {
      await Promise.all([requesting, branchUpload.keyboard.press("Enter")]);
      await expect(uploadButton).toBeDisabled();
      await expect(uploadButton).toBeFocused();
      await branchUpload.keyboard.press("Enter");
    } finally {
      releaseFailedUpload.resolve();
    }
    const unconfirmedUpload = "未能確認上載結果。保留同一個檔案同資料，再撳「上載」。";
    await expect(branchUpload.locator("#asset-upload-error")).toHaveText(unconfirmedUpload);
    await expect(uploadButton).toBeFocused();
    await expect(uploadButton).toHaveAccessibleDescription(unconfirmedUpload);
    await branchUpload.keyboard.press("Enter");
    await expect(fileError).toHaveText("只接受 JPEG、PNG、WebP 或 PDF。");
    await expect(fileInput).toBeFocused();
    await expect(fileInput).toHaveAccessibleDescription("只接受 JPEG、PNG、WebP 或 PDF。");
    await expect(branchUpload.locator("#asset-location")).toContainText("分店");
    await expect(branchUpload.locator("#asset-alt")).toHaveValue(branchDescription);
    expect(await fileInput.evaluate((input: HTMLInputElement) => Array.from(input.files ?? [], file => file.name))).toEqual([branchFilename]);
    await Promise.all([
      branchUpload.waitForEvent("requestfailed", { predicate: request => request.method() === "POST" && request.url() === uploadUrl, timeout: 45_000 }),
      uploadButton.click(),
    ]);
    expect(firstBranchAssetId).toMatch(/^[a-f0-9-]{36}$/);
    await expect(uploadButton).toHaveAccessibleDescription(unconfirmedUpload);
    await expect(uploadButton).toBeFocused();
    const [branchReceipt] = await Promise.all([
      branchUpload.waitForResponse(response => response.request().method() === "POST" && response.url() === uploadUrl, { timeout: 15_000 }),
      branchUpload.keyboard.press("Enter"),
    ]);
    expect(uploadRequests).toBe(4);
    expect(branchReceipt.status()).toBe(200);
    const { assetId: branchAssetId } = await branchReceipt.json() as { assetId: string };
    expect(branchAssetId).toBe(firstBranchAssetId);
    expect(sql(environment.db, `select count(*) from assets where workspace_id='${merchant.workspaceId}' and location_id='${merchant.otherLocationId}' and filename='${branchFilename}';`)).toBe("1");
    expect(sql(environment.db, `select count(*) from audit_events where workspace_id='${merchant.workspaceId}' and entity_id='${branchAssetId}' and event='asset.uploaded';`)).toBe("1");
    console.log("Upload kept the file and focus through connection and validation errors, then recovered the committed branch photo with one asset and one upload audit event.");
    await expect(branchUpload).toHaveURL(`${assetsUrl}?location=other#asset-${branchAssetId}`);
    const branchHeading = branchUpload.getByRole("heading", { name: branchFilename, exact: true });
    await expect(branchHeading).toBeFocused();
    await expect(branchUpload.locator(`#asset-${assetId}`)).toHaveCount(0);
    expect(sql(environment.db, `select location_id from assets where id='${branchAssetId}' and workspace_id='${merchant.workspaceId}';`)).toBe(merchant.otherLocationId);
    await branchUpload.reload();
    await expect(branchHeading).toBeFocused();
    await expect(branchHeading).toBeInViewport();
    await branchUpload.goto(`${assetsUrl}?location=primary#asset-${branchAssetId}`);
    await waitForPageReady(branchUpload);
    await expect(branchHeading).toHaveCount(0);
    await expect(branchUpload.locator(`#asset-${assetId}`)).toBeVisible();
    console.log("Upload handoff focused the card after upload and reload, and kept other-branch assets out of scope.");
  } finally {
    await closeRehearsalPage(branchUpload);
  }

  const captionRequest = {
    workspace_id: merchant.workspaceId,
    template_key: "social-post",
    location_id: merchant.locationId,
    objective: "寫一段 Instagram 帖文",
    run: false,
  };
  async function openCaptionTask(photoId?: string) {
    const response = await page.request.post(`${environment.app}/api/actions`, {
      data: { ...captionRequest, caption_photo_id: photoId },
    });
    expect(response.status(), await response.text()).toBe(201);
    const { actionId } = await response.json() as { actionId: string };
    expect(actionId).toMatch(/^[a-f0-9-]{36}$/);
    return actionId;
  }
  const baselineCaptionId = await openCaptionTask();

  await captionLink.focus();
  await page.keyboard.press("Enter");
  // A newer approved photo in the same shop must never label the selected draft.
  const secondPhotoId = sql(environment.db, `insert into assets(workspace_id,location_id,kind,storage_path,filename,rights_status,rights_confirmed_at)
    values ('${merchant.workspaceId}','${merchant.locationId}','image','fixture/other-photo.webp','另一張相.webp','approved',now()) returning id;`);
  expect(secondPhotoId).toMatch(/^[a-f0-9-]{36}$/);
  await expect(page).toHaveURL(`${environment.app}${home}/actions/new?photo=${assetId}&location=primary#caption-draft`, { timeout: 15_000 });
  await waitForPageReady(page);
  const captionForm = page.locator("#caption-draft");
  await expect(captionForm.getByRole("heading", { name: "寫一段 Instagram 帖文", exact: true })).toBeInViewport();
  await expect(captionForm).toHaveAccessibleName("寫一段 Instagram 帖文");
  await expect(captionForm, "The Assets link should move keyboard focus into the caption form").toBeFocused();
  await page.keyboard.press("Tab");
  await expect(captionForm.locator("summary")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(captionForm.locator("#objective")).toBeFocused();
  await captionForm.locator("#objective").fill(captionRequest.objective);
  await page.keyboard.press("Tab");
  const startCaption = captionForm.getByRole("button", { name: "開始寫稿", exact: true });
  await expect(startCaption).toBeFocused();
  const createCaptionUrl = `${environment.app}/api/actions`;
  const disconnectCaption = Promise.withResolvers<void>();
  let createdBeforeDisconnect: string | undefined;
  let captionStartRequests = 0;
  await page.route(createCaptionUrl, async route => {
    if (route.request().method() !== "POST") return route.continue();
    captionStartRequests++;
    if (captionStartRequests !== 1) return route.continue();
    const response = await route.fetch({ maxRedirects: 0 });
    if (response.ok()) ({ actionId: createdBeforeDisconnect } = await response.json());
    await disconnectCaption.promise;
    await route.abort("failed");
  });
  try {
    await Promise.all([
      page.waitForRequest(request => request.method() === "POST" && request.url() === createCaptionUrl, { timeout: 15_000 }),
      page.keyboard.press("Enter"),
    ]);
    await expect(captionForm.getByRole("status")).toHaveText("正在開啟帖文待辦");
    await expect(startCaption).toBeDisabled();
    await expect(startCaption).toBeFocused();
    await page.keyboard.press("Enter");
  } finally {
    disconnectCaption.resolve();
  }
  const retryCaption = captionForm.getByRole("button", { name: "重試", exact: true });
  const connectionError = "連線中斷，請再試開啟待辦。";
  await expect(captionForm.getByRole("alert")).toContainText(connectionError);
  await expect(retryCaption).toBeFocused();
  await expect(retryCaption).toHaveAccessibleDescription(new RegExp(connectionError));
  await expect(captionForm.locator("#objective")).toHaveValue(captionRequest.objective);
  expect(createdBeforeDisconnect).toMatch(/^[a-f0-9-]{36}$/);
  expect(captionStartRequests).toBe(1);
  await page.keyboard.press("Enter");
  await expect(page.locator("#input-asset_or_text_only")).toBeVisible({ timeout: 15_000 });
  await page.unroute(createCaptionUrl);
  expect(captionStartRequests).toBe(2);
  await waitForPageReady(page);
  const assetSelect = page.locator("#input-asset_or_text_only");
  const description = page.locator("#input-alt_text");
  const captionDetailUrl = new URL(page.url());
  const captionActionId = captionDetailUrl.pathname.split("/").at(-1);
  expect(captionActionId).toMatch(/^[a-f0-9-]{36}$/);
  expect(captionActionId, "The photo handoff should open its own caption task").not.toBe(baselineCaptionId);
  expect(captionActionId, "Retry should reopen the exact task created before the response was lost").toBe(createdBeforeDisconnect);
  expect(captionDetailUrl.searchParams.get("photo")).toBe(assetId);
  expect(captionDetailUrl.hash).toBe("#inputs");
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`)).toBe("0");
  await expect(assetSelect).toHaveText(filename);
  await expect(description).toHaveValue(savedPhotoDescription);
  await expect(page.locator("#inputs"), "Start writing should focus the caption inputs").toBeFocused();
  await expect(assetSelect).toBeInViewport();
  await page.keyboard.press("Tab");
  await expect(assetSelect).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(description).toBeFocused();
  const taskPath = `${captionDetailUrl.pathname}?location=primary`;
  await openQueue();
  await page.getByRole("article").locator(`a[href="${taskPath}"]`).first().click();
  await expect(page).toHaveURL(`${environment.app}${taskPath}`);
  await expect(assetSelect, "The Tasks link should restore the photo selected when the task was started").toHaveText(filename);
  await expect(description).toHaveValue(savedPhotoDescription);
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`)).toBe("0");
  expect(await openCaptionTask(assetId.toUpperCase())).toBe(captionActionId);
  const secondCaptionId = await openCaptionTask(secondPhotoId);
  expect([baselineCaptionId, captionActionId]).not.toContain(secondCaptionId);
  expect(await openCaptionTask(secondPhotoId)).toBe(secondCaptionId);
  expect(sql(environment.db, `select count(*) from action_runs where action_id in ('${captionActionId}','${secondCaptionId}');`)).toBe("0");
  console.log("Caption handoff recovered the same task after a lost response, and different photos opened separate tasks.");

  const otherBranchPhoto = sql(environment.db, `insert into assets(workspace_id,location_id,kind,storage_path,filename,alt_text,rights_status)
    values ('${merchant.workspaceId}','${merchant.otherLocationId}','image','fixture/branch.jpg','分店相片.jpg','分店相片','approved') returning id;`);
  const rejectedPhoto = sql(environment.db, `insert into assets(workspace_id,location_id,kind,storage_path,filename,alt_text,rights_status)
    values ('${merchant.workspaceId}','${merchant.locationId}','image','fixture/rejected.jpg','已拒絕相片.jpg','已拒絕相片','rejected') returning id;`);
  const fallback = await page.context().newPage();
  try {
    const conflictingUrl = new URL(captionDetailUrl);
    conflictingUrl.searchParams.set("photo", secondPhotoId);
    await fallback.goto(conflictingUrl.href);
    await expect(fallback.locator("#input-asset_or_text_only")).toHaveText(filename);

    await fallback.goto(`${environment.app}${home}/actions/${secondCaptionId}?location=primary#inputs`);
    await waitForPageReady(fallback);
    await expect(fallback.locator("#input-asset_or_text_only")).toHaveText("另一張相.webp");
    const lostDraftDescription = "另一碟雞飯嘅練習相";
    await fallback.locator("#input-alt_text").fill(lostDraftDescription);
    const secondRunUrl = `${environment.app}/api/actions/${secondCaptionId}/run`;
    let secondRunRequests = 0;
    let upstreamStatus: number | undefined;
    let completedBeforeDisconnect: { runId: string; versionId: string } | undefined;
    await fallback.route(secondRunUrl, async route => {
      if (route.request().method() !== "POST") return route.continue();
      secondRunRequests++;
      try {
        const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
        upstreamStatus = response.status();
        if (response.ok()) completedBeforeDisconnect = await response.json();
      } catch {
        // Assert the upstream receipt on the test thread, without logging request headers.
      } finally {
        await route.abort("failed").catch(() => {});
      }
    });
    const generateSecond = fallback.locator("#inputs").getByRole("button", { name: "儲存資料並重新生成", exact: true });
    await generateSecond.focus();
    await Promise.all([
      fallback.waitForEvent("requestfailed", { predicate: request => request.method() === "POST" && request.url() === secondRunUrl, timeout: 45_000 }),
      fallback.keyboard.press("Enter"),
    ]);
    expect(upstreamStatus).toBe(200);
    const reloadDraft = fallback.getByRole("button", { name: "重新讀取草稿與執行狀態", exact: true });
    await expect(reloadDraft).toBeFocused();
    await expect(reloadDraft).toBeInViewport();
    await expect(reloadDraft).toHaveAccessibleDescription(/草稿可能已經生成/);
    const editCaption = fallback.getByRole("button", { name: "更改帖文資料", exact: true });
    await expect(generateSecond.or(editCaption)).toBeDisabled();
    expect(secondRunRequests).toBe(1);
    expect(completedBeforeDisconnect?.runId).toMatch(/^[a-f0-9-]{36}$/);
    expect(completedBeforeDisconnect?.versionId).toMatch(/^[a-f0-9-]{36}$/);
    await Promise.all([
      fallback.waitForEvent("framenavigated", { predicate: frame => frame === fallback.mainFrame(), timeout: 15_000 }),
      fallback.keyboard.press("Enter"),
    ]);
    await expect(reloadDraft).toHaveCount(0);
    await expect(fallback.locator("#draft-content")).toHaveValue(caption);
    expect(sql(environment.db, `select id || '|' || state from action_runs where action_id='${secondCaptionId}';`))
      .toBe(`${completedBeforeDisconnect!.runId}|succeeded`);
    expect(sql(environment.db, `select id || '|' || approval_state from output_versions where action_id='${secondCaptionId}';`))
      .toBe(`${completedBeforeDisconnect!.versionId}|draft`);
    expect(secondRunRequests).toBe(1);
    await fallback.unroute(secondRunUrl);
    console.log("Caption read-back recovered the exact saved draft after a lost generation response without another run.");

    await fallback.goto(`${environment.app}${home}/actions/new?photo=${rejectedPhoto}&location=primary#caption-draft`);
    await waitForPageReady(fallback);
    const newCaption = fallback.locator("#caption-draft");
    await newCaption.getByRole("button", { name: "開始寫稿", exact: true }).focus();
    await fallback.keyboard.press("Enter");
    const unavailablePhoto = newCaption.getByRole("alert");
    await expect(unavailablePhoto).toContainText("呢張相而家唔可以用");
    const returnToAssets = unavailablePhoto.getByRole("link", { name: "相片同餐牌", exact: true });
    await expect(returnToAssets).toHaveAttribute("href", `${home}/business/assets?location=primary`);
    await expect(returnToAssets).toBeFocused();

    for (const unavailable of [otherBranchPhoto, rejectedPhoto]) {
      expect(unavailable).toMatch(/^[a-f0-9-]{36}$/);
      const denied = await fallback.request.post(`${environment.app}/api/actions`, {
        data: { ...captionRequest, caption_photo_id: unavailable },
      });
      expect(denied.status()).toBe(409);
      expect(await denied.json()).toEqual({ error: "caption_photo_unavailable" });
      const unavailableUrl = new URL(`${environment.app}${home}/actions/${baselineCaptionId}?location=primary`);
      unavailableUrl.searchParams.set("photo", unavailable);
      await fallback.goto(unavailableUrl.href);
      const fallbackPicker = fallback.locator("#input-asset_or_text_only");
      await expect(fallbackPicker).toBeVisible();
      await expect(fallback.locator("#input-alt_text")).toHaveValue("");
      await waitForPageReady(fallback);
      await fallbackPicker.click();
      await expect(fallback.getByRole("option", { name: /分店相片|已拒絕相片/ })).toHaveCount(0);
    }
  } finally {
    await closeRehearsalPage(fallback);
  }

  const recovery = await page.context().newPage();
  try {
    const created = await recovery.request.post(`${environment.app}/api/actions`, {
      data: { workspace_id: merchant.workspaceId, template_key: "social-post", location_id: merchant.locationId, objective: "練習相片使用權更改" },
    });
    expect(created.status()).toBe(201);
    const { actionId: recoveryId } = await created.json() as { actionId: string };
    expect(recoveryId).toMatch(/^[a-f0-9-]{36}$/);
    await recovery.goto(`${environment.app}${home}/actions/${recoveryId}?photo=${assetId}&location=primary`);
    await waitForPageReady(recovery);
    await expect(recovery.locator("#input-asset_or_text_only")).toHaveText(filename);
    const revoked = await recovery.request.patch(rightsUrl, { data: { rights_status: "rejected", locale: "zh-HK" } });
    expect(revoked.status()).toBe(200);
    const reopened = await page.context().newPage();
    try {
      await reopened.goto(`${environment.app}${taskPath}`);
      await waitForPageReady(reopened);
      await expect(reopened.locator("#inputs .limitation-note")).toContainText("請揀另一張已確認使用權嘅相，或者改用純文字");
      await expect(reopened.locator("#input-alt_text")).toHaveValue("");
      await reopened.locator("#input-asset_or_text_only").click();
      await expect(reopened.getByRole("option", { name: filename, exact: true })).toHaveCount(0);
      expect(sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`)).toBe("0");
      console.log("Reopening the caption restored the recorded photo until its rights changed, then offered a replacement.");
    } finally {
      await reopened.close();
    }
    const run = async () => {
      const [response] = await Promise.all([
        recovery.waitForResponse(response => response.request().method() === "POST" &&
          new URL(response.url()).pathname === `/api/actions/${recoveryId}/run`, { timeout: 15_000 }),
        recovery.locator("#inputs").getByRole("button", { name: "儲存資料並重新生成", exact: true }).press("Enter"),
      ]);
      expect(response.status()).toBe(200);
      return response.json();
    };
    const refused = await run();
    expect(refused.factsNeeded).toContain("asset_or_text_only");
    expect(refused.versionId).toBeUndefined();
    await expect(recovery.locator("#input-alt_text")).toHaveValue("");
    const recoveryPicker = recovery.locator("#input-asset_or_text_only");
    await expect(recoveryPicker, "Refused photo inputs should return focus to the refreshed picker").toBeFocused();
    await expect(recoveryPicker).toBeInViewport();
    await expect(recoveryPicker).toHaveAccessibleDescription(/請揀另一張已確認使用權嘅相，或者改用純文字/);
    await recovery.keyboard.press("Enter");
    await expect(recovery.getByRole("option", { name: filename, exact: true })).toHaveCount(0);
    await expect(recovery.getByRole("option", { name: "純文字（不使用相片）", exact: true })).toBeVisible();
    await recovery.keyboard.press("Escape");
    await recovery.reload();
    await waitForPageReady(recovery);
    await expect(recovery.locator("#inputs .limitation-note")).toContainText("請揀另一張已確認使用權嘅相，或者改用純文字");
    await expect(recovery.locator("#input-alt_text")).toHaveValue("");
    await recovery.locator("#input-asset_or_text_only").click();
    await expect(recovery.getByRole("option", { name: filename, exact: true })).toHaveCount(0);
    await recovery.getByRole("option", { name: "純文字（不使用相片）", exact: true }).click();
    const recovered = await run();
    expect(recovered.versionId).toMatch(/^[a-f0-9-]{36}$/);
    expect(sql(environment.db, `select provided_inputs->>'text_only' from actions where id='${recoveryId}' and provided_inputs->>'asset_id' is null and provided_inputs->>'alt_text' is null;`)).toBe("true");
    const restored = await recovery.request.patch(rightsUrl, { data: { rights_status: "approved", alt_text: savedPhotoDescription, locale: "zh-HK" } });
    expect(restored.status()).toBe(200);
    console.log("Caption input recovery passed after photo rights changed during the task.");
  } finally {
    await recovery.close();
  }

  // Another tab changed photo rights. Read the restored list before testing the original task.
  await page.reload();
  await waitForPageReady(page);
  await expect(assetSelect).toHaveText(filename);
  await description.fill("一碟雞飯配青菜");
  await assetSelect.click();
  await page.getByRole("option", { name: "純文字（不使用相片）", exact: true }).click();
  await expect(description).toHaveCount(0);
  await assetSelect.click();
  await page.getByRole("option", { name: filename, exact: true }).click();
  await expect(description).toHaveValue(savedPhotoDescription);
  const firstDescription = "一碟雞飯放喺白色碟上";
  const confirmedDescription = "一碟雞飯放喺白色碟上，旁邊有青瓜";
  await description.fill(firstDescription);
  const saveCaptionInputs = page.locator("#inputs").getByRole("button", { name: "儲存資料並重新生成", exact: true });
  const captionInputsUrl = `${environment.app}/api/actions/${captionActionId}`;
  const releaseInputsFailure = Promise.withResolvers<void>();
  let captionInputsRequests = 0;
  await page.route(captionInputsUrl, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    captionInputsRequests++;
    if (captionInputsRequests !== 1) return route.continue();
    await releaseInputsFailure.promise;
    await route.abort("failed");
  });
  await saveCaptionInputs.focus();
  try {
    await Promise.all([
      page.waitForRequest(request => request.method() === "PATCH" && request.url() === captionInputsUrl, { timeout: 15_000 }),
      page.keyboard.press("Enter"),
    ]);
    await expect(saveCaptionInputs).toBeDisabled();
    await expect(saveCaptionInputs).toBeFocused();
    await page.keyboard.press("Enter");
  } finally {
    releaseInputsFailure.resolve();
  }
  const inputSaveError = "儲存資料期間連線中斷。資料仲喺表格入面，請再試。";
  await expect(page.locator("#inputs").getByRole("alert")).toHaveText(inputSaveError);
  await expect(saveCaptionInputs).toBeFocused();
  await expect(saveCaptionInputs).toHaveAccessibleDescription(inputSaveError);
  await expect(assetSelect).toHaveText(filename);
  await expect(description).toHaveValue(firstDescription);
  expect(captionInputsRequests).toBe(1);
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`)).toBe("0");

  const waitForCaptionRun = () => page.waitForResponse(response => response.request().method() === "POST" &&
    new URL(response.url()).pathname === `/api/actions/${captionActionId}/run`, { timeout: 15_000 });
  const setModelMode = async (mode: "invalid" | "success") => {
    expect((await fetch(`${environment.llm}/mode`, { method: "POST", body: mode })).ok).toBe(true);
  };
  await setModelMode("invalid");
  try {
    const [failed] = await Promise.all([
      waitForCaptionRun(),
      page.keyboard.press("Enter"),
    ]);
    expect(captionInputsRequests).toBe(2);
    await page.unroute(captionInputsUrl);
    expect(failed.status()).toBe(200);
    const failure = await failed.json();
    expect(failure).toMatchObject({ state: "failed", error: "未能讀取草稿" });
    expect(failure.versionId).toBeUndefined();
    expect(sql(environment.db, `select count(*) from output_versions where action_id='${captionActionId}';`)).toBe("0");
    expect(JSON.parse(sql(environment.db, `select provided_inputs from actions where id='${captionActionId}';`)))
      .toMatchObject({ asset_id: assetId, alt_text: firstDescription, text_only: false });
  } finally {
    await setModelMode("success");
  }

  expect(sql(environment.db, `select action_state from actions where id='${captionActionId}';`)).toBe("ready");
  const runsBeforePhotoRecheck = sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`);
  const revokedAfterFailure = await page.request.patch(rightsUrl, { data: { rights_status: "rejected", locale: "zh-HK" } });
  expect(revokedAfterFailure.status()).toBe(200);
  try {
    await page.reload();
    await waitForPageReady(page);
    await expect(page.locator("#inputs .limitation-note")).toContainText("請揀另一張已確認使用權嘅相，或者改用純文字");
    await expect(description).toHaveValue("");
    await expect(page.getByTestId("saved-caption-source")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "生成草稿", exact: true })).toBeDisabled();
    await assetSelect.click();
    await expect(page.getByRole("option", { name: filename, exact: true })).toHaveCount(0);
    await expect(page.getByRole("option", { name: "純文字（不使用相片）", exact: true })).toBeVisible();
    expect(sql(environment.db, `select count(*) from action_runs where action_id='${captionActionId}';`)).toBe(runsBeforePhotoRecheck);
  } finally {
    const restoredAfterFailure = await page.request.patch(rightsUrl, { data: { rights_status: "approved", locale: "zh-HK" } });
    expect(restoredAfterFailure.status()).toBe(200);
  }

  await page.reload();
  await waitForPageReady(page);
  const editor = page.locator(".draft-editor-card");
  await expect(editor.getByRole("alert")).toContainText("上次生成失敗");
  await expect(page.locator("#draft-content")).toHaveValue("");
  const savedSource = editor.getByTestId("saved-caption-source");
  await expect(savedSource).toContainText("已儲存嘅帖文資料");
  await expect(savedSource).toContainText(firstDescription);
  await expect(savedSource).toContainText("已確認使用權");
  await expect(savedSource.getByRole("link", { name: filename, exact: true }))
    .toHaveAttribute("href", `${home}/business/assets?location=primary#asset-${assetId}`);
  const editCaptionInputs = editor.getByRole("button", { name: "更改帖文資料", exact: true });
  await editCaptionInputs.click();
  await expect(assetSelect).toBeFocused();
  await expect(assetSelect).toContainText(filename);
  await expect(description).toHaveValue(firstDescription);
  await description.fill("呢個改動唔需要儲存");
  await page.locator("#inputs").getByRole("button", { name: "取消", exact: true }).click();
  await expect(savedSource).toContainText(firstDescription);
  await expect(editor.getByRole("button", { name: "生成草稿", exact: true })).toBeEnabled();
  await editCaptionInputs.click();
  await expect(description).toHaveValue(firstDescription);
  await description.fill(confirmedDescription);
  const releaseCaptionResponse = Promise.withResolvers<void>();
  const captionRunUrl = `${environment.app}/api/actions/${captionActionId}/run`;
  await page.route(captionRunUrl, async route => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    await releaseCaptionResponse.promise;
    await route.fulfill({ response });
  });
  const [generated] = await Promise.all([
    waitForCaptionRun(),
    (async () => {
      try {
        await saveCaptionInputs.click();
        await tasks.focus();
      } finally {
        releaseCaptionResponse.resolve();
      }
    })(),
  ]);
  await page.unroute(captionRunUrl);
  expect(generated.status(), `Caption generation failed: ${await generated.text()}`).toBe(200);
  await expect(editor.getByRole("alert")).toHaveCount(0);
  await expect(savedSource).toHaveCount(0);
  const { runId, versionId } = await generated.json() as { runId: string; versionId: string };
  expect(runId).toMatch(/^[a-f0-9-]{36}$/);
  expect(versionId).toMatch(/^[a-f0-9-]{36}$/);
  expect(sql(environment.db, `select approval_state from output_versions where id='${versionId}' and action_run_id='${runId}';`)).toBe("draft");
  await expect(page.locator(".draft-editor-card")).toContainText(confirmedDescription);
  const photoReference = page.locator(".draft-editor-card .asset-reference");
  await expect(photoReference.getByText(filename, { exact: true })).toBeVisible();
  await expect(photoReference).toContainText("已確認使用權");
  await expect(tasks, "A completed draft should preserve focus moved to another control while waiting").toBeFocused();
  const savedRun = JSON.parse(sql(environment.db, `select json_build_object('action_id',action_id,'inputs',input->'provided_inputs') from action_runs
    where id='${runId}' and workspace_id='${merchant.workspaceId}' and agent_key='social_post' and state='succeeded';`));
  expect(savedRun.action_id).toMatch(/^[a-f0-9-]{36}$/);
  expect(savedRun.inputs).toMatchObject({ asset_id: assetId, alt_text: confirmedDescription, text_only: false });
  console.log("Caption retry after reload restored saved inputs, discarded a cancelled edit, and used the confirmed correction in a new draft.");

  const captionVersion = await saveManualEdit(page, editedCaption, savedRun.action_id);
  await expect(photoReference.getByText(filename, { exact: true })).toBeVisible();
  await expect(photoReference).toContainText("修改前草稿用嘅相片");
  const approvalUrl = `${environment.app}/api/versions/${captionVersion}/approve`;
  const approvalAuditCount = () => sql(environment.db, `select count(*) from audit_events where workspace_id='${merchant.workspaceId}' and event='version.approved' and entity_id='${captionVersion}';`);
  const captionDeliveryCount = () => sql(environment.db, `select count(*) from deliveries where version_id='${captionVersion}';`);
  let firstApprovalStatus: number | undefined;
  await page.route(approvalUrl, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      firstApprovalStatus = response.status();
    } catch {
      // Confirm the upstream approval on the test thread.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  const [retryApproval] = await Promise.all([
    page.waitForResponse(response => response.request().method() === "POST" && response.url() === approvalUrl, { timeout: 60_000 }),
    approveVersion(page, editedCaption, async () => {
      const alert = page.locator(".approval-panel").getByRole("alert");
      await expect(alert).toContainText("Kinnso 未能核實第 2 版有冇確認成功", { timeout: 40_000 });
      expect(firstApprovalStatus).toBe(200);
      expect(approvalAuditCount()).toBe("1");
      expect(captionDeliveryCount()).toBe("0");
      await expect(page.locator("#draft-content")).toHaveValue(editedCaption);
    }),
  ]);
  expect(retryApproval.status()).toBe(200);
  expect(await retryApproval.json()).toMatchObject({ state: "approved", idempotent: true, versionNo: 2 });
  expect(approvalAuditCount()).toBe("1");
  expect(captionDeliveryCount()).toBe("0");
  console.log("A lost caption approval response recovered the same Version 2 without a second approval event or a delivery.");
  const captionCopyUrl = `${environment.app}/api/versions/${captionVersion}/export`;
  const beforeCopy = "練習剪貼簿原有內容";
  await page.evaluate(text => navigator.clipboard.writeText(text), beforeCopy);
  let firstCopyReceipt: { counted: boolean; deliveryId: string } | undefined;
  await page.route(captionCopyUrl, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      if (response.ok()) firstCopyReceipt = await response.json();
    } catch {
      // Assert the receipt on the test thread after the browser sees the disconnect.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  const [lostCopy] = await Promise.all([
    page.waitForEvent("requestfailed", { predicate: request => request.method() === "POST" && request.url() === captionCopyUrl, timeout: 45_000 }),
    page.keyboard.press("Enter"),
  ]);
  expect(firstCopyReceipt?.counted).toBe(true);
  expect(captionDeliveryCount()).toBe("1");
  const captionDeliveryPanel = page.locator(".approval-panel");
  const copyCaptionButton = captionDeliveryPanel.getByRole("button", { name: "複製", exact: true });
  const captionCopied = captionDeliveryPanel.getByText("已複製第 2 版", { exact: true });
  await expect(copyCaptionButton).toBeFocused();
  await expect(copyCaptionButton).toHaveAccessibleDescription(/未能完成第 2 版嘅複製/);
  await expect(captionCopied).toHaveCount(0);
  expect(sql(environment.db, `select count(*) from audit_events where entity_id='${savedRun.action_id}' and event='action.copy_follow_up_recorded';`)).toBe("0");
  // Read access is for assertions after the first attempt under the headed session's write-only permissions.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: environment.app });
  await expectClipboard(page, beforeCopy);
  const recoveredCopy = await copyApprovedVersion(page, captionVersion, false, () => page.keyboard.press("Enter"));
  const originalKey = lostCopy.postDataJSON().idempotency_key;
  expect(typeof originalKey).toBe("string");
  expect(recoveredCopy.receipt.request().postDataJSON().idempotency_key === originalKey).toBe(true);
  expect(recoveredCopy.delivery.deliveryId).toBe(firstCopyReceipt?.deliveryId);
  expect(captionDeliveryCount()).toBe("1");
  await expect(captionCopied).toBeVisible();
  await expect(captionDeliveryPanel.getByRole("alert")).toHaveCount(0);
  await expectClipboard(page, editedCaption);
  console.log("Retrying Copy after a lost receipt recovered the same delivery and wrote the exact approved text without a second count.");
  await copyWithClipboardDenied(page, captionVersion, false, editedCaption);
  const restoreDownload = await page.evaluateHandle(() => {
    const createObjectURL = URL.createObjectURL;
    URL.createObjectURL = blob => {
      if (blob instanceof Blob && blob.type.startsWith("text/markdown")) throw new Error("Simulated browser download failure");
      return createObjectURL(blob);
    };
    return () => { URL.createObjectURL = createObjectURL; };
  });
  try {
    const [receipt] = await Promise.all([waitForDelivery(page, captionVersion), page.keyboard.press("Enter")]);
    expect(receipt.request().postDataJSON()).toMatchObject({ mode: "export" });
    expect(receipt.status()).toBe(200);
    expect(await receipt.json()).toMatchObject({ counted: false });
    await expect(downloadButton(page)).toHaveAccessibleDescription(/未能開始下載第 2 版嘅文字檔/);
    await expect(downloadButton(page)).toBeFocused();
  } finally {
    await restoreDownload.evaluate(restore => restore());
    await restoreDownload.dispose();
  }
  let lostExportReceipt: { counted: boolean; deliveryId: string } | undefined;
  await page.route(captionCopyUrl, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      if (response.ok()) lostExportReceipt = await response.json();
    } catch {
      // Assert the server receipt after the browser observes the failed request.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  const [lostExport] = await Promise.all([
    page.waitForEvent("requestfailed", { predicate: request => request.method() === "POST" && request.url() === captionCopyUrl, timeout: 45_000 }),
    page.keyboard.press("Enter"),
  ]);
  expect(lostExport.postDataJSON()).toMatchObject({ mode: "export" });
  expect(lostExportReceipt?.counted).toBe(false);
  await expect(downloadButton(page)).toBeFocused();
  await expect(downloadButton(page)).toBeEnabled();
  await expect(downloadButton(page)).toHaveAccessibleDescription(/未能開始下載第 2 版嘅文字檔/);
  const [captionDownloadPath, recoveredExport] = await Promise.all([
    downloadApprovedVersion(page, captionVersion, "social-post-v2.md", downloads.settleText),
    waitForDelivery(page, captionVersion),
  ]);
  expect(await recoveredExport.json()).toMatchObject({ counted: false, deliveryId: lostExportReceipt?.deliveryId });
  expect(recoveredExport.request().postDataJSON().idempotency_key === lostExport.postDataJSON().idempotency_key).toBe(true);
  await expect(downloadButton(page)).not.toHaveAttribute("aria-describedby");
  console.log("Caption download kept keyboard focus and recovered the same approved file after a browser failure and a lost receipt.");
  expect((await readFile(captionDownloadPath, "utf8")).trimEnd()).toBe(`${editedCaption}\n\n---\n圖片替代文字: ${confirmedDescription}`);
  await expect.poll(() => sql(environment.db, `select v.alt_text from deliveries d
    join output_versions v on v.id=d.version_id and v.workspace_id=d.workspace_id
    where d.workspace_id='${merchant.workspaceId}' and v.id='${captionVersion}'
      and v.author_type='user' and v.action_run_id is null and d.counted;`)).toBe(confirmedDescription);
  expect(sql(environment.db, `select body from output_versions where action_run_id='${runId}';`)).toBe(caption);

  const captionUrl = page.url();

  await page.goto(`${assetsUrl}?location=primary#asset-${assetId}`);
  await waitForPageReady(page);
  await captionLink.click();
  await expect(page).toHaveURL(`${environment.app}${home}/actions/new?photo=${assetId}&location=primary#caption-draft`);
  await waitForPageReady(page);
  await captionForm.locator("#objective").fill(laterObjective);
  await captionForm.getByRole("button", { name: "開始寫稿", exact: true }).click();
  await expect(assetSelect).toHaveText(filename, { timeout: 15_000 });
  const laterCaptionId = new URL(page.url()).pathname.split("/").at(-1);
  expect(laterCaptionId).toMatch(/^[a-f0-9-]{36}$/);
  expect(laterCaptionId).not.toBe(captionActionId);
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${laterCaptionId}';`)).toBe("0");
  await openQueue();
  const laterPath = `${home}/actions/${laterCaptionId}?location=primary`;
  const laterCard = page.locator(".action-card").filter({ has: page.locator(`a[href="${laterPath}"]`) });
  await expect(laterCard.locator(".action-card-content"), "The saved objective should distinguish the new caption in Tasks").toContainText(laterObjective);
  const originalCard = page.locator(".action-card").filter({ has: page.locator(`a[href="${taskPath}"]`) });
  await expect(originalCard).toBeVisible();
  await expect(originalCard.locator(".action-card-content")).not.toContainText(laterObjective);
  await checkQueueCursorRecovery(page, queueUrl);
  await openQueue();
  await waitForPageReady(page);
  const taskSearch = page.getByRole("searchbox", { name: "搵待辦", exact: true });
  await taskSearch.fill("介紹午市");
  await taskSearch.press("Enter");
  await expect(page).toHaveURL(url => url.pathname === `${home}/actions` && url.searchParams.get("location") === "primary" && url.searchParams.get("q") === "介紹午市");
  const filteredCards = page.locator(".action-card");
  await expect(filteredCards).toHaveCount(1);
  await expect(filteredCards.locator(".action-card-content")).toContainText(laterObjective);
  await filteredCards.locator(`a[href^="${laterPath}&queue="]`).click();
  await expect(page).toHaveURL(url => url.pathname === `${home}/actions/${laterCaptionId}` &&
    url.searchParams.get("location") === "primary" &&
    new URLSearchParams(url.searchParams.get("queue") ?? "").get("q") === "介紹午市");
  await expect(page.locator(".action-detail-header")).toContainText(laterObjective);
  await expect(assetSelect).toHaveText(filename);
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${laterCaptionId}';`)).toBe("0");
  console.log("Tasks showed the new caption objective and reopened the separate task with its saved photo and zero runs.");
  await waitForPageReady(page);
  await expect(saveCaptionInputs).toBeEnabled({ timeout: 15_000 });
  const laterRunUrl = `${environment.app}/api/actions/${laterCaptionId}/run`;
  const [laterRun] = await Promise.all([
    page.waitForResponse(response => response.url() === laterRunUrl && response.request().method() === "POST", { timeout: 30_000 }),
    saveCaptionInputs.press("Enter"),
  ]);
  expect(laterRun.ok(), "The reopened caption generation request should succeed").toBe(true);
  const laterDraftField = page.locator("#draft-content");
  await expect(laterDraftField, "The local drafting fixture should receive the reopened task's objective").toHaveValue(laterCaption, { timeout: 15_000 });
  await expect(laterDraftField, "Confirming photo inputs should move keyboard focus to the saved draft").toBeFocused();
  await expect(laterDraftField).toBeInViewport();
  expect(sql(environment.db, `select approval_state from output_versions where action_id='${laterCaptionId}';`)).toBe("draft");
  expect(sql(environment.db, `select count(*) from deliveries d join output_versions v on v.id=d.version_id and v.workspace_id=d.workspace_id where v.action_id='${laterCaptionId}';`)).toBe("0");
  console.log("The later task's saved objective reached the local drafting fixture and its caption stayed in draft.");

  await openQueue();
  const review = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "回覆評論", exact: true }) });
  const [reviewTab] = await Promise.all([
    page.context().waitForEvent("page", { timeout: 15_000 }),
    review.locator(`a[href="${reviewPath}"]`).click({ modifiers: ["ControlOrMeta"] }),
  ]);
  await reviewTab.bringToFront();
  await expect(reviewTab).toHaveURL(`${environment.app}${reviewPath}`, { timeout: 15_000 });
  await waitForPageReady(reviewTab);
  await reviewTab.getByRole("button", { name: "生成草稿", exact: true }).click();
  await expect(reviewTab.locator("#draft-content")).toHaveValue(reviewReply, { timeout: 15_000 });
  await enterManualEdit(reviewTab, editedReviewReply);
  const reviewSaveUrl = `${environment.app}/api/actions/${merchant.actionId}/versions`;
  const reviewDraftCard = reviewTab.locator(".draft-editor-card");
  const reviewSave = reviewDraftCard.getByRole("button", { name: "儲存手動修改為新版本", exact: true });
  let savedReply: { versionId: string; versionNo: number } | undefined;
  await reviewTab.route(reviewSaveUrl, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 30_000 });
      if (response.status() === 201) savedReply = await response.json();
    } catch {
      // Assert the saved version on the test thread after the browser receives the failure.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  await Promise.all([
    reviewTab.waitForEvent("requestfailed", { predicate: request => request.method() === "POST" && request.url() === reviewSaveUrl, timeout: 45_000 }),
    reviewSave.press("Enter"),
  ]);
  if (!savedReply) throw new Error("The review save did not return an exact version before the receipt was dropped.");
  expect(savedReply.versionNo).toBe(2);
  const reviewVersion = savedReply.versionId;
  expect(reviewVersion).toMatch(/^[a-f0-9-]{36}$/);
  await expect(reviewDraftCard.getByRole("status").filter({ hasText: /未能確認修改有冇儲存/ })).toBeVisible();
  await expect(reviewSave).toBeFocused();
  await expect(reviewTab.locator("#draft-content")).toHaveValue(editedReviewReply);
  await reviewDraftCard.getByRole("button", { name: "安全載入最新狀態", exact: true }).press("Enter");
  const savedComparison = reviewTab.locator("#latest-saved-draft");
  await expect(savedComparison).toHaveValue(editedReviewReply);
  await expect(savedComparison).toBeFocused();
  await reviewDraftCard.getByRole("button", { name: "用已儲存嘅第 2 版", exact: true }).press("Enter");
  await expect(reviewTab.locator("#draft-content")).toBeFocused();
  await expect(reviewTab.locator(".approval-panel .review-sheet")).toContainText("第 2 版");
  expect(sql(environment.db, `select count(*) from output_versions where action_id='${merchant.actionId}';`)).toBe("2");
  console.log("The lost manual-save receipt recovered the exact saved review draft without another version.");
  await approveVersion(reviewTab, editedReviewReply);
  await copyWithClipboardDenied(reviewTab, reviewVersion, true, editedCaption);
  expect(sql(environment.db, `select count(*) from audit_events
    where entity_id='${merchant.actionId}' and event='action.copy_follow_up_recorded';`)).toBe("0");
  await expect.poll(() => sql(environment.db, `select v.version_no || ':' || v.body
    from deliveries d join output_versions v on v.id=d.version_id and v.workspace_id=d.workspace_id
    where d.workspace_id='${merchant.workspaceId}' and v.id='${reviewVersion}'
      and v.approval_state='approved' and d.counted;`)).toBe(`2:${editedReviewReply}`);
  expect(sql(environment.db, `select body from output_versions where action_id='${merchant.actionId}' and version_no=1;`)).toBe(reviewReply);

  const reviewDownloadPath = await downloadApprovedVersion(reviewTab, reviewVersion, "review-response-v2.md", downloads.settleText);
  expect((await readFile(reviewDownloadPath, "utf8")).trim()).toBe(editedReviewReply);
  await expect(reviewTab.locator(".approval-panel").getByText("已複製第 2 版", { exact: true })).toHaveCount(0);
  await copyApprovedVersion(reviewTab, reviewVersion, false);
  await expect(reviewTab.locator(".approval-panel").getByText("已複製第 2 版", { exact: true })).toBeVisible();
  await expectClipboard(reviewTab, editedReviewReply);
  await expect(downloadButton(reviewTab)).toHaveCount(0);
  const versionHistory = reviewTab.getByRole("tab", { name: "紀錄", exact: true });
  await versionHistory.press("Enter");
  await expect(versionHistory).toHaveAttribute("aria-selected", "true");
  const workflow = reviewTab.locator(".owner-workflow-disclosure");
  await workflow.locator(":scope > summary").press("Enter");
  const editApprovedReply = workflow.getByRole("button", { name: "改稿", exact: true });
  // The successful clipboard cue appears before Copy's follow-up unlocks editing.
  await expect(editApprovedReply).toBeEnabled({ timeout: 15_000 });
  await editApprovedReply.press("Enter");
  await expect(reviewTab.getByRole("tab", { name: "寫稿同確認", exact: true })).toHaveAttribute("aria-selected", "true");
  const approvedReplyField = reviewTab.locator("#draft-content");
  await expect(approvedReplyField).toBeEditable();
  await expect(approvedReplyField).toBeFocused();
  await expect(approvedReplyField).toHaveValue(editedReviewReply);
  await expect(reviewTab.locator(".draft-editor-card").getByRole("button", { name: "儲存手動修改為新版本", exact: true })).toBeDisabled();

  const localReply = "多謝你鍾意我哋嘅雞飯！";
  const newerReply = "多謝你特登留低呢個評價。";
  await approvedReplyField.fill(localReply);
  await page.goto(`${environment.app}${reviewPath}`);
  await expect(page.locator("#draft-content")).toHaveValue(editedReviewReply);
  const competingSave = await page.request.post(`${environment.app}/api/actions/${merchant.actionId}/versions`, {
    data: { body: newerReply, base_version_id: reviewVersion },
  });
  expect(competingSave.status()).toBe(201);
  const { versionId: newerReplyId, versionNo: newerReplyNo } = await competingSave.json() as { versionId: string; versionNo: number };
  await reviewTab.bringToFront();
  const staleSave = await submitManualEdit(reviewTab, merchant.actionId);
  expect(staleSave.status()).toBe(409);
  expect(await staleSave.json()).toEqual({ error: "version_conflict" });
  await expect(approvedReplyField).toHaveValue(localReply);
  await versionHistory.press("Enter");
  const historyLayout = reviewTab.locator(".history-layout");
  await historyLayout.locator("summary").press("Enter");
  await historyLayout.getByRole("button", { name: "安全載入最新狀態", exact: true }).press("Enter");
  await expect(reviewTab.getByRole("tab", { name: "寫稿同確認", exact: true })).toHaveAttribute("aria-selected", "true");
  const comparison = reviewTab.getByLabel("最新已儲存草稿（供比較）", { exact: true });
  await expect(comparison).toHaveValue(newerReply);
  await expect(comparison).toBeFocused();
  await expect(comparison).toBeInViewport();
  await expect(approvedReplyField).toHaveValue(localReply);
  await reviewTab.keyboard.press("Tab");
  await expect(reviewTab.getByRole("button", { name: `保留我的修改，以第 ${newerReplyNo} 版為基礎`, exact: true })).toBeFocused();
  await reviewTab.keyboard.press("Enter");
  await expect(comparison).toHaveCount(0);
  await expect(approvedReplyField).toHaveValue(localReply);
  await expect(approvedReplyField).toBeFocused();
  const rebasedSave = await submitManualEdit(reviewTab, merchant.actionId);
  expect(rebasedSave.request().postDataJSON()).toMatchObject({ body: localReply, base_version_id: newerReplyId });
  expect(rebasedSave.status()).toBe(201);
  const { versionNo: retainedReplyNo } = await rebasedSave.json() as { versionNo: number };
  expect(retainedReplyNo).toBe(newerReplyNo + 1);
  await expect(reviewTab.locator(".review-sheet")).toContainText(localReply);
  await expect(reviewTab.getByRole("dialog")).toHaveCount(0);
  console.log("A two-tab review conflict preserved the local edit, focused the comparison and rebased only after the owner chose to keep it.");
  await reviewTab.close();
  await page.bringToFront();
  await waitForPageReady(page);
  const otherWorkflow = page.locator(".owner-workflow-disclosure");
  await otherWorkflow.locator(":scope > summary").press("Enter");
  await otherWorkflow.getByRole("button", { name: "改稿", exact: true }).press("Enter");
  const otherDraft = page.locator("#draft-content");
  await expect(otherDraft).toHaveValue(editedReviewReply);
  const discardedText = "多謝你分享，等我哋再睇吓。";
  await otherDraft.fill(discardedText);
  const otherStaleSave = await submitManualEdit(page, merchant.actionId);
  expect(otherStaleSave.status()).toBe(409);
  await page.locator(".draft-editor-card").getByRole("button", { name: "安全載入最新狀態", exact: true }).press("Enter");
  const otherComparison = page.getByLabel("最新已儲存草稿（供比較）", { exact: true });
  await expect(otherComparison).toHaveValue(localReply);
  await expect(otherComparison).toBeFocused();
  await expect(otherDraft).toHaveValue(discardedText);
  const discard = page.getByRole("button", { name: "放棄本機修改，使用最新草稿", exact: true });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(discard).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(otherComparison).toHaveCount(0);
  await expect(otherDraft).toHaveValue(localReply);
  await expect(otherDraft).toBeFocused();
  await expect(otherDraft).toBeInViewport();
  await expect(page.locator(".approval-panel").getByRole("button", { name: "確認呢一版", exact: true })).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".review-sheet")).toContainText(`第 ${retainedReplyNo} 版`);
  expect(sql(environment.db, `select count(*) || ':' || max(version_no) from output_versions where action_id='${merchant.actionId}';`)).toBe(`${retainedReplyNo}:${retainedReplyNo}`);
  console.log("Discarding a conflicting edit focused the exact saved reply without creating another version.");
  await checkPreviewVersionHandoff(page, queueUrl, merchant.actionId, reviewVersion, { id: newerReplyId, number: newerReplyNo, body: newerReply });
  await checkSecondaryQueueViews(page, queueUrl, merchant.actionId);
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted;`)).toBe("2");
  console.log("Mobile journey passed. Caption and review downloads matched their approved versions, and retries added no counted delivery.");
  return { captionUrl, assetId, filename, captionVersion, textDownloadPaths: [captionDownloadPath, reviewDownloadPath] };
}

async function stopRehearsalRoutes(page: Page) {
  // A route waiting on a fixture can reject as Chromium shuts down. Keep the
  // context's network restrictions installed while retiring page-level routes.
  await page.unrouteAll({ behavior: "ignoreErrors" });
}

async function closeRehearsalPage(page: Page) {
  await cleanupFixtures([
    ["the rehearsal tab request handlers", () => stopRehearsalRoutes(page)],
    ["the rehearsal tab", () => page.close()],
  ]);
}

async function checkPracticePrerequisites(needsHeadedChromium: boolean, signal: AbortSignal) {
  signal.throwIfAborted();
  assertNoAcceptanceEnvFiles();
  try {
    if (!(await stat(acceptanceNextCli)).isFile()) throw new Error("Expected a Next.js CLI file");
    await access(acceptanceNextCli, constants.R_OK);
  } catch {
    throw new Error("Practice could not read the Next.js CLI. Run from the pilot checkout and check its dependencies with corepack pnpm install --frozen-lockfile.");
  }
  if (needsHeadedChromium) {
    try {
      const executable = chromium.executablePath();
      if (!(await stat(executable)).isFile()) throw new Error("Expected a Chromium executable file");
      await access(executable, constants.X_OK);
    } catch {
      throw new Error("Headed practice Chromium is missing or inaccessible. Run corepack pnpm exec playwright install chromium in this checkout and check access to the browser installation.");
    }
  }

  let photo: Buffer;
  try {
    photo = await readFile(practicePhotoPath, { signal });
    const { type, width, height } = imageSize(photo);
    if (type !== "jpg" || width < 2 || height < 2 || photo.length > 5 * 1024 * 1024) {
      throw new Error("Invalid practice JPEG");
    }
  } catch {
    throw new Error(`Practice photo is missing or invalid. Restore test/e2e/practice/${practicePhotoName} from the pilot checkout.`);
  }

  const docker = promisify(execFile);
  const dockerEnv = { ...process.env };
  let context = dockerEnv.DOCKER_CONTEXT || undefined;
  if (context) delete dockerEnv.DOCKER_HOST;
  const dockerOptions = { encoding: "utf8" as const, timeout: 10_000, windowsHide: true, signal, env: dockerEnv };
  async function checkDocker(args: string[]) {
    signal.throwIfAborted();
    const probe = docker("docker", args, dockerOptions);
    // execFile rejects on abort before the child has closed its stdio.
    const closed = new Promise<void>(resolve => probe.child.once("close", () => resolve()));
    try {
      return await probe;
    } finally {
      await closed;
    }
  }
  // DOCKER_CONTEXT takes precedence over DOCKER_HOST. Inspecting a context
  // reads its local configuration before any command touches the daemon.
  let endpoint = dockerEnv.DOCKER_HOST;
  if (!endpoint) {
    try {
      context ??= (await checkDocker(["context", "show"])).stdout.trim();
      const { stdout } = await checkDocker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}", "--", context]);
      endpoint = stdout.trim();
    } catch {
      throw new Error("Practice could not read the Docker context. Install Docker and select a local context.");
    }
  }
  const localSocket = endpoint.startsWith("unix:///") || /^npipe:\/\/[/\\]{2}\.[/\\]pipe[/\\][^/\\]+$/i.test(endpoint);
  const loopbackTcp = /^tcp:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/i.test(endpoint);
  if (!localSocket && !loopbackTcp) throw new Error("Practice requires a local Docker endpoint. Select your local Docker context and check DOCKER_HOST and DOCKER_CONTEXT.");

  // Keep a named TCP context's saved TLS settings. Socket and explicit-host
  // selections can use the inspected address directly.
  const dockerArgs = loopbackTcp && context && context !== "default"
    ? ["--context", context]
    : ["--host", endpoint];
  let serverOs: string;
  try {
    const { stdout } = await checkDocker([...dockerArgs, "version", "--format", "{{.Server.Os}}"]);
    serverOs = stdout.trim();
  } catch {
    throw new Error("Practice could not reach Docker. Start your local Docker engine and wait for it to become ready.");
  }
  if (serverOs !== "linux") throw new Error("Practice PostgreSQL needs Docker in Linux container mode.");

  try {
    await checkDocker([...dockerArgs, "image", "inspect", POSTGRES_FIXTURE_IMAGE, "--format", "{{.Id}}"]);
  } catch {
    throw new Error(`Practice needs the cached ${POSTGRES_FIXTURE_IMAGE} image. Prepare it with docker pull ${POSTGRES_FIXTURE_IMAGE} before the session.`);
  }
  return { photo, dockerArgs };
}

async function preparePracticeBrowserDownloads(directory: string) {
  const downloadsPath = join(directory, "chromium");
  await mkdir(downloadsPath);
  return downloadsPath;
}

function practiceDownloadCleanup(label: string, directory: string | undefined) {
  return [
    directory ? `${label} at "${directory}"` : label,
    () => directory ? rm(directory, { recursive: true, force: true, maxRetries: 3 }) : undefined,
  ] as const;
}

async function checkHeadedPhotoDownload(photo: Buffer, signal: AbortSignal) {
  let browser: Browser | undefined;
  let browserClose: Promise<void> | undefined;
  let directory: string | undefined;
  const photoUrl = `data:image/jpeg;base64,${photo.toString("base64")}`;
  const closeBrowser = () => browserClose ??= browser?.close();
  const interruptBrowser = () => { void closeBrowser()?.catch(() => undefined); };
  signal.addEventListener("abort", interruptBrowser, { once: true });
  let recovery = `Could not prepare a temporary download folder. Check write access to ${tmpdir()} and retry.`;
  try {
    signal.throwIfAborted();
    console.log("Opening Chromium for practice preflight…");
    directory = await mkdtemp(join(tmpdir(), "kinnso-practice-photo-"));
    const downloadsPath = await preparePracticeBrowserDownloads(directory);
    signal.throwIfAborted();
    recovery = "Could not open headed Chromium. Run preflight from the desktop that will host the session.";
    browser = await chromium.launch({
      headless: false, downloadsPath, timeout: 15_000, proxy: { server: practiceBrowserProxy },
      handleSIGINT: false, handleSIGTERM: false,
    });
    signal.throwIfAborted();
    recovery = "Could not verify the sample photo in headed Chromium. Check that Chromium can display the practice tab at phone width.";
    const page = await browser.newPage({ viewport: mobileViewport, serviceWorkers: "block" });
    await page.route("**/*", route => route.request().url() === fimmickEditorUrl
      ? route.fulfill(photoHandoff(photoUrl))
      : route.abort("blockedbyclient"));
    await page.goto(fimmickEditorUrl, { timeout: 5_000 });
    await checkPracticePhotoPreview(page);
    recovery = "Could not verify the JPEG download. Check that Chromium allows downloads and the temporary folder is writable.";
    const download = await clickPracticePhotoDownload(page, photoUrl);
    const destination = join(directory, practicePhotoName);
    await savePracticePhotoDownload(download, destination, photo);
    if (!(await readFile(destination)).equals(photo)) throw new Error("Unexpected practice photo bytes");
  } catch {
    if (!signal.aborted) throw new Error(`Practice preflight failed. ${recovery}`);
  } finally {
    try {
      await cleanupFixtures([
        ["preflight Chromium", closeBrowser],
        practiceDownloadCleanup("the preflight download folder", directory),
      ]);
    } catch (error) {
      if (!(error instanceof FixtureCleanupError)) throw error;
      throw new Error(`Practice preflight cleanup incomplete. ${error.message}`);
    } finally {
      signal.removeEventListener("abort", interruptBrowser);
    }
  }
}

async function runPracticePreflight() {
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const requestStop = (name: "SIGINT" | "SIGTERM") => {
    if (signal.aborted) return;
    console.log("Stopping practice preflight. Waiting for local cleanup…");
    shutdown.abort(name);
  };
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  try {
    console.log("Checking local practice prerequisites…");
    const prerequisites = await checkPracticePrerequisites(true, signal).catch(error => {
      if (!signal.aborted) throw error;
    });
    if (prerequisites && !signal.aborted) await checkHeadedPhotoDownload(prerequisites.photo, signal);
    if (signal.aborted) {
      process.exitCode = signal.reason === "SIGINT" ? 130 : 143;
      console.log("Practice preflight stopped. Local cleanup is complete.");
    } else {
      console.log(`Practice preflight passed. Headed Chromium previewed the practice JPEG, verified the downloaded bytes and cleared the test copy. The local Next.js CLI, Linux Docker and cached ${POSTGRES_FIXTURE_IMAGE} are available.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Practice preflight failed.");
    process.exitCode = 1;
  } finally {
    process.off("SIGINT", requestStop);
    process.off("SIGTERM", requestStop);
  }
}

async function main(args: string[]) {
  if (args[0] === "--worksheet-tally") {
    const directory = args[1];
    const json = args.includes("--json");
    const rest = args.slice(1).filter(arg => arg !== "--json");
    if (!directory || directory.startsWith("--") || rest.length !== 1) {
      throw new Error("Usage: corepack pnpm pilot:local --worksheet-tally <directory> [--json]");
    }
    try {
      // The package manager can hand the path back with escaped separators;
      // resolve once so the printed path is the real one.
      const report = await tallyWorksheetDirectory(resolve(directory));
      console.log(json ? JSON.stringify(report, null, 2) : formatTallyReport(report));
      if (report.status !== "ready") process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not tally the observation worksheets.");
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === "--worksheet-check") {
    const path = args[1];
    const json = args.includes("--json");
    const rest = args.slice(1).filter(arg => arg !== "--json");
    if (!path || path.startsWith("--") || rest.length !== 1) {
      throw new Error("Usage: corepack pnpm pilot:local --worksheet-check <file> [--json]");
    }
    try {
      const target = resolve(path);
      const report = await checkWorksheetFile(target);
      console.log(json ? JSON.stringify(report, null, 2) : formatWorksheetReport(report, target));
      if (report.status !== "valid") process.exitCode = 1;
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not check the observation worksheet.");
      process.exitCode = 1;
    }
    return;
  }
  if (args.length === 2 && args[0] === "--observation-template" && args[1] && !args[1].startsWith("--")) {
    try {
      const path = await writeObservationTemplate(args[1]);
      console.log(`Blank local practice worksheet saved at:\n  ${path}`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Could not write the observation worksheet.");
      process.exitCode = 1;
    }
    return;
  }
  const check = args.length === 1 && args[0] === "--check";
  const preflight = args.length === 1 && args[0] === "--preflight";
  const mobile = args.length === 1 && args[0] === "--mobile";
  if (args.length && !check && !preflight && !mobile) {
    throw new Error("Usage: corepack pnpm pilot:local [--preflight | --check | --mobile | --observation-template <file> | --worksheet-check <file> [--json] | --worksheet-tally <directory> [--json]]");
  }
  if (preflight) return runPracticePreflight();
  const viewport = check || mobile ? mobileViewport : undefined;

  const shutdown = new AbortController();
  const interrupted = new Error("Practice was interrupted");
  let browser: Browser | undefined;
  let browserClose: Promise<void> | undefined;
  const closeBrowser = () => {
    if (browserClose || !browser) return browserClose;
    const openedBrowser = browser;
    const rehearsalPages = check ? openedBrowser.contexts().flatMap(context => context.pages()) : [];
    return browserClose = cleanupFixtures([
      ...rehearsalPages.map(page => ["the rehearsal tab request handlers", () => stopRehearsalRoutes(page)] as const),
      ["Chromium", () => openedBrowser.close()],
    ]);
  };
  const requestStop = () => {
    if (shutdown.signal.aborted) return;
    if (check) process.exitCode = 1;
    console.log("Stopping practice. Waiting for local cleanup…");
    shutdown.abort(interrupted);
    // Interrupt pending Playwright operations. Teardown awaits this same promise.
    void closeBrowser()?.catch(() => undefined);
  };
  process.on("SIGINT", requestStop);
  process.on("SIGTERM", requestStop);
  let blob: Awaited<ReturnType<typeof startBlobServer>> | undefined;
  let environment: AcceptanceEnvironment | undefined;
  let practicePage: Page | undefined;
  let handoffReady = false;
  let handoffAt: Date | undefined;
  const terminal = check ? undefined : watchPracticeTerminal();
  let terminalStartupEnd: PracticeTerminalEndReason | undefined;
  const stopBeforeHandoff = () => {
    if (handoffReady || shutdown.signal.aborted || !terminal?.reason) return;
    terminalStartupEnd = terminal.reason;
    requestStop();
  };
  terminal?.signal.addEventListener("abort", stopBeforeHandoff, { once: true });
  const prerequisiteStep = "checking local practice prerequisites";
  let startupStep = prerequisiteStep;
  const reportStartupStep = (step: string) => {
    startupStep = step;
    if (!check) console.log(`Practice is ${step}…`);
  };
  const openPracticeBrowser = (downloadsPath: string) => chromium.launch({
    headless: check,
    downloadsPath,
    handleSIGINT: false,
    handleSIGTERM: false,
    proxy: { server: practiceBrowserProxy, bypass: "localhost" },
  });
  let sessionDownloadDirectory: string | undefined;
  let savePracticePhoto: Promise<boolean> | undefined;
  const pendingPhotoDownloads = new Set<Download>();
  const pendingTextDownloads = new Map<Promise<string | null>, string>();
  let ending = false;
  const isClosing = () => ending || shutdown.signal.aborted || browserClose !== undefined;
  let cleanupFailed = false;
  const reportCleanupFailure = (error: FixtureCleanupError) => {
    process.exitCode = 1;
    console.error(`Practice cleanup incomplete. ${error.message}`);
  };
  try {
    console.log("Checking local practice prerequisites…");
    if (terminal?.signal.aborted) stopBeforeHandoff();
    const { photo, dockerArgs } = await checkPracticePrerequisites(!check, shutdown.signal);
    shutdown.signal.throwIfAborted();
    const photoUrl = `data:image/jpeg;base64,${photo.toString("base64")}`;
    startupStep = "preparing the temporary download folder and photo store";
    sessionDownloadDirectory = await mkdtemp(join(tmpdir(), "kinnso-practice-photo-"));
    shutdown.signal.throwIfAborted();
    const photoDownloadPath = join(sessionDownloadDirectory, practicePhotoName);
    const browserDownloadDirectory = await preparePracticeBrowserDownloads(sessionDownloadDirectory);
    shutdown.signal.throwIfAborted();
    if (check) {
      console.log("Opening headless Chromium for the local practice check…");
      try {
        browser = await openPracticeBrowser(browserDownloadDirectory);
      } catch (error) {
        console.error("Could not launch headless Chromium for the practice check. If the browser is missing, run corepack pnpm exec playwright install chromium in this checkout.");
        throw error;
      }
      shutdown.signal.throwIfAborted();
    }
    const practiceBlob = await startBlobServer();
    blob = practiceBlob;
    shutdown.signal.throwIfAborted();
    startupStep = "starting the local workspace";
    console.log("Starting the local restaurant practice workspace…");
    const reportTarget = { url: "", database: "" };
    environment = await startEnvironment(undefined, {
      tmpfs: true,
      dockerArgs,
      quiet: !check,
      beforeUse: async fixture => { reportTarget.database = fixture.databaseName; },
      runtimeReady: url => { reportTarget.url = url; },
    }, { blob: practiceBlob.config, llmOutput: practiceDraft, signal: shutdown.signal, onStartupStep: reportStartupStep });
    shutdown.signal.throwIfAborted();
    const origin = assertLocalOrigin(environment.app);
    if (check) {
      console.log("Checking public routes on the local practice server…");
      const status = await runLaunchCheck(["--origin", origin, "--expect-closed-billing"], {
        timeoutMs: 45_000,
        fetchImpl: (input, init) => {
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.origin !== origin) throw new Error("Public check requires the owned practice server");
          const signal = init?.signal ? AbortSignal.any([init.signal, shutdown.signal]) : shutdown.signal;
          return fetch(input, { ...init, signal, redirect: "manual" });
        },
      });
      shutdown.signal.throwIfAborted();
      if (status !== 0) throw new Error("Local public launch check failed");
    }
    reportStartupStep("preparing the 錦汶館 practice shop");
    const merchant = await seedMerchant(environment, "hk");
    shutdown.signal.throwIfAborted();
    setPilotRestaurant(environment, merchant);
    sql(environment.db, `update locations set name='主店' where id='${merchant.locationId}';
      update locations set name='分店' where id='${merchant.otherLocationId}';
      update actions set summary=summary || jsonb_build_object('zh-HK', '${reviewSummary}'),
        provided_inputs=provided_inputs || '{"reviews_without_response":"好鍾意你哋嘅雞飯。","language":"zh-HK"}'::jsonb
        where id='${merchant.actionId}';`);
    if (!browser) {
      reportStartupStep("opening the practice browser");
      browser = await openPracticeBrowser(browserDownloadDirectory);
    }
    shutdown.signal.throwIfAborted();
    const context = await browser.newContext({
      baseURL: origin,
      serviceWorkers: "block",
      viewport,
    });
    const textDownloads = new WeakMap<Download, Promise<string | null>>();
    context.on("page", tab => {
      tab.on("download", download => {
        if (isClosing()) return;
        if (isPracticePhotoDownload(download, photoUrl)) {
          // Each click gets a fresh save. Serialize writes to the shared staging filename.
          pendingPhotoDownloads.add(download);
          savePracticePhoto = Promise.resolve(savePracticePhoto)
            .then(() => savePracticePhotoDownload(download, photoDownloadPath, photo))
            .then(() => {
              pendingPhotoDownloads.delete(download);
              if (!check && !isClosing()) console.log(`Practice photo saved:\n  ${photoDownloadPath}`);
              return true;
            }, () => {
              pendingPhotoDownloads.delete(download);
              if (!check && !isClosing()) console.error(`Practice photo save failed. Click 下載練習相 again or select the bundled photo:\n  ${practicePhotoPath}`);
              return false;
            });
          return;
        }
        const confirmed = confirmPracticeTextDownload(download, origin, browserDownloadDirectory, isClosing, () => {
          if (confirmed) pendingTextDownloads.delete(confirmed);
        });
        if (confirmed) {
          textDownloads.set(download, confirmed);
          pendingTextDownloads.set(confirmed, download.suggestedFilename());
        }
      });
    });
    await context.route("**/*", route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === origin) return route.continue();
      if (request.method() === "GET" && request.resourceType() === "document" && url.href === fimmickEditorUrl) {
        return route.fulfill(photoHandoff(photoUrl));
      }
      const preview = request.method() === "GET" ? practiceBlob.preview(url) : null;
      if (preview) return route.fulfill({ ...preview, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
      return route.abort("blockedbyclient");
    });
    await context.grantPermissions(["clipboard-write"], { origin });
    const page = await context.newPage();
    practicePage = page;
    reportStartupStep("signing in to the local practice shop");
    await signIn(page, environment, merchant);
    reportStartupStep("opening 錦汶館 → 今日");
    const home = `/zh-HK/owner/${merchant.slug}`;
    const todayPath = `${home}?location=primary`;
    const today = await page.goto(todayPath);
    expect(today?.status(), "Practice Today page should open successfully").toBe(200);
    await waitForPageReady(page);
    await expect(page).toHaveURL(`${origin}${todayPath}`);
    const shell = page.locator(".workspace-shell");
    await expect(shell.getByText("錦汶館", { exact: true }).filter({ visible: true })).toBeVisible();
    const main = shell.getByRole("main");
    await expect(main.getByRole("heading", { name: "今日", exact: true })).toBeVisible();
    startupStep = "checking the 回覆評論 task and its primary-location link";
    const firstTask = main.locator(".home-v2-next");
    await expect(firstTask.getByRole("heading", { name: "回覆評論", exact: true })).toBeVisible();
    await expect(firstTask.getByText(reviewSummary, { exact: true })).toBeVisible();
    await expect(firstTask.getByRole("link").and(page.locator(`a[href="${home}/actions/${merchant.actionId}?location=primary"]`))).toBeVisible();
    startupStep = "checking the primary-location 待辦 link";
    await expect(shell.getByRole("link", { name: "待辦", exact: true })
      .and(page.locator(`a[href="${home}/actions?location=primary"]`))).toBeVisible();
    if (viewport) {
      startupStep = "checking the phone-width layout and navigation";
      expect(await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))).toEqual(viewport);
      await expect(page.locator(".mobile-bottom-nav")).toBeVisible();
    }
    shutdown.signal.throwIfAborted();

    if (check) {
      const practiceEnvironment = environment;
      let textDownloadPaths: string[] = [];
      await checkDecisionPack(practiceEnvironment, merchant, reportTarget, async () => {
        const journey = await checkSession(page, practiceEnvironment, merchant, home, practiceBlob.origin, {
          photoPath: photoDownloadPath,
          photoUrl,
          settlePhoto: async () => (await savePracticePhoto) ?? false,
          settleText: async download => (await textDownloads.get(download)) ?? null,
        });
        const { captionUrl, assetId, filename, captionVersion } = journey;
        textDownloadPaths = journey.textDownloadPaths;
        const revoked = await page.request.patch(`${origin}/api/workspaces/${merchant.workspaceId}/assets/${assetId}`, {
          data: { rights_status: "rejected", locale: "zh-HK" },
        });
        expect(revoked.status()).toBe(200);
        await page.goto(captionUrl);
        const photoReference = page.locator(".draft-editor-card .asset-reference");
        await expect(photoReference.getByText(filename, { exact: true })).toBeVisible();
        await expect(photoReference).toContainText("使用權已拒絕");
        await expect(page.locator("#draft-content")).toHaveValue(editedCaption);
        await page.locator(".draft-editor-card").getByRole("link", { name: "前往相片", exact: true }).click();
        await expect(page).toHaveURL(`${origin}${home}/business/assets?location=primary#asset-${assetId}`);
        const recoveryHeading = page.locator(`#asset-${assetId}`).getByRole("heading", { name: filename, exact: true });
        await expect(recoveryHeading).toBeFocused();
        await expect(recoveryHeading).toBeInViewport();
        const cardUrl = page.url();
        await page.evaluate(() => { window.location.hash = "main-content"; });
        await expect(page).toHaveURL(`${origin}${home}/business/assets?location=primary#main-content`);
        const approvedAssets = page.getByRole("tab", { name: /^已確認/ });
        await approvedAssets.click();
        await expect(approvedAssets).toHaveAttribute("aria-selected", "true");
        await expect(recoveryHeading).toHaveCount(0);
        await page.goBack();
        await expect(page).toHaveURL(cardUrl);
        await expect(recoveryHeading, "Returning to a photo link should reveal its card even when a tab hides it").toBeFocused();
        await expect(recoveryHeading).toBeInViewport();
        await approvedAssets.click();
        await expect(recoveryHeading).toHaveCount(0);
        console.log("Assets returned to the linked card from an excluding filter, then accepted a new manual filter.");

        await page.goto(captionUrl);
        await waitForPageReady(page);
        const replacePhoto = page.getByRole("button", { name: "換相或改用純文字", exact: true });
        const assetSelect = page.locator("#input-asset_or_text_only");
        await replacePhoto.click();
        await assetSelect.click();
        await expect(page.getByRole("option", { name: filename, exact: true })).toHaveCount(0);
        await page.getByRole("option", { name: "另一張相.webp", exact: true }).click();
        await page.getByRole("button", { name: "取消更改相片", exact: true }).click();
        await expect(assetSelect).toHaveCount(0);
        await expect(page.locator("#draft-content")).toHaveValue(editedCaption);

        const generateReplacement = async () => {
          const [replacement] = await Promise.all([
            page.waitForResponse(response => response.request().method() === "POST" &&
              /^\/api\/actions\/[^/]+\/run$/.test(new URL(response.url()).pathname), { timeout: 15_000 }),
            page.locator("#inputs").getByRole("button", { name: "儲存資料並重新生成", exact: true }).click(),
          ]);
          expect(replacement.status()).toBe(200);
          const { runId, versionId } = await replacement.json() as { runId: string; versionId: string };
          expect(runId).toMatch(/^[a-f0-9-]{36}$/);
          expect(versionId).toMatch(/^[a-f0-9-]{36}$/);
          expect(sql(practiceEnvironment.db, `select approval_state from output_versions where id='${versionId}';`)).toBe("draft");
          return JSON.parse(sql(practiceEnvironment.db, `select input->'provided_inputs' from action_runs where id='${runId}';`));
        };

        await replacePhoto.click();
        await assetSelect.click();
        await page.getByRole("option", { name: "另一張相.webp", exact: true }).click();
        const replacementDescription = "另一碟雞飯";
        await page.locator("#input-alt_text").fill(replacementDescription);
        const photoRun = await generateReplacement();
        expect(photoRun).toMatchObject({ asset_id: expect.stringMatching(/^[a-f0-9-]{36}$/), alt_text: replacementDescription, text_only: false });
        expect(photoRun.asset_id).not.toBe(assetId);
        await expect(photoReference.getByText("另一張相.webp", { exact: true })).toBeVisible();

        const secondRejection = await page.request.patch(`${origin}/api/workspaces/${merchant.workspaceId}/assets/${photoRun.asset_id}`, {
          data: { rights_status: "rejected", locale: "zh-HK" },
        });
        expect(secondRejection.status()).toBe(200);
        await page.goto(captionUrl);
        await waitForPageReady(page);
        await replacePhoto.click();
        await assetSelect.click();
        await page.getByRole("option", { name: "純文字（不使用相片）", exact: true }).click();
        await expect(page.locator("#input-alt_text")).toHaveCount(0);
        expect(await generateReplacement()).toMatchObject({ asset_id: null, alt_text: null, text_only: true });
        await expect(page.locator("#draft-content")).toHaveValue(textOnlyCaption);
        await expect(photoReference).toHaveCount(0);
        await expect(page.locator(".approval-panel").getByRole("button", { name: "確認呢一版", exact: true })).toBeEnabled();
        expect(sql(practiceEnvironment.db, `select body from output_versions where id='${captionVersion}';`)).toBe(editedCaption);
        console.log("Photo recovery passed. Assets opened the exact card, and both replacement choices created fresh drafts.");
        await checkPilotWeeklyPreference(page, practiceEnvironment, merchant);
        console.log("Weekly preference passed. Both settings persisted after reload and the weekly outbox stayed empty.");
      });
      const notesDirectory = join(sessionDownloadDirectory!, "notes");
      await mkdir(notesDirectory);
      const blankWorksheet = join(notesDirectory, "practice-99.md");
      await writeObservationTemplate(blankWorksheet);
      await expect(writeObservationTemplate(blankWorksheet)).rejects.toThrow("already exists");
      expect(await checkWorksheetFile(blankWorksheet)).toMatchObject({ status: "incomplete", ownerCode: null });
      expect(await tallyWorksheetDirectory(notesDirectory)).toMatchObject({ status: "incomplete", reviewed: 0, sets: [] });
      console.log("Observation files checked. A blank worksheet was saved, a second save was refused and the unedited record stayed out of the tally.");

      const closedInput = new PassThrough();
      const inputTimeout = AbortSignal.timeout(5_000);
      const inputStopped = waitForPracticeEnd(page, inputTimeout, { input: closedInput, serverExited: environment.serverExited });
      closedInput.end();
      expect(await inputStopped).toBe("terminal-ended");
      expect(inputTimeout.aborted).toBe(false);
      expect(page.isClosed()).toBe(false);
      console.log("Practice shutdown passed. Closing terminal input ends the wait with the Kinnso tab still open.");

      const otherTab = await context.newPage();
      const input = new PassThrough();
      const stopTimeout = AbortSignal.timeout(5_000);
      const stopped = waitForPracticeEnd(page, stopTimeout, { input, serverExited: environment.serverExited });
      try {
        await closeRehearsalPage(page);
        expect(await stopped).toBe("tab-closed");
        expect(stopTimeout.aborted).toBe(false);
        expect(otherTab.isClosed()).toBe(false);
        expect(textDownloadPaths).toHaveLength(2);
        await Promise.all(textDownloadPaths.map(path => access(path)));
        console.log("Practice shutdown passed. Closing the Kinnso tab ends the session even with another tab open.");
      } finally {
        input.destroy();
      }
    } else {
      environment.serverExited.throwIfAborted();
      shutdown.signal.throwIfAborted();
      await warmSessionPages(page, [
        `${origin}${home}/actions?location=primary`,
        `${origin}${home}/actions/${merchant.actionId}?location=primary`,
        `${origin}${home}/actions/new`,
        `${origin}${home}/business`,
        `${origin}${home}/business/assets?location=primary`,
        `${origin}${home}/settings`,
        `${origin}${home}/settings/plan`,
        `${origin}${todayPath}`,
      ]);
      environment.serverExited.throwIfAborted();
      handoffReady = true;
      handoffAt = new Date();
      console.log("錦汶館 is open in Chromium. Press Enter here or close the Kinnso tab to end the session.");
      console.log(sessionReadyLine(handoffAt));
      if (viewport) console.log(`Mobile layout: ${viewport.width} × ${viewport.height} CSS pixels in desktop Chromium.`);
      console.log("Drafts and sign-in are local, and Chromium blocks external sites.");
      console.log(`After 下載練習相, select the saved file in the upload dialog:\n  ${photoDownloadPath}`);
      console.log(`If the download is unavailable, select the bundled photo:\n  ${practicePhotoPath}`);
      console.log("Photo by Misaochan, Wikimedia Commons, CC BY 4.0. See the facilitator guide for attribution.");
      const reason = await waitForPracticeEnd(page, shutdown.signal, { terminal, serverExited: environment.serverExited });
      ending = true;
      const endedAt = new Date();
      const outcome = practiceEndOutcome[reason];
      if (outcome.exitCode) process.exitCode = outcome.exitCode;
      console.log(`Practice ending. ${outcome.message}`);
      if (handoffAt) {
        console.log(sessionWindowLine(handoffAt, endedAt));
      }
      const pending = pendingPracticeDownloadMessage([
        ...(pendingPhotoDownloads.size ? [practicePhotoName] : []),
        ...pendingTextDownloads.values(),
      ]);
      if (pending) console.log(pending);
    }
  } catch (error) {
    if (error instanceof FixtureCleanupError) {
      reportCleanupFailure(error);
      return;
    }
    if (terminalStartupEnd === "enter") {
      console.log("Practice stopped before owner handoff. Enter was pressed in the practice terminal.");
    } else if (terminalStartupEnd) {
      process.exitCode = 1;
      console.error(`Practice startup failed. ${practiceEndOutcome[terminalStartupEnd].message} Open a terminal that stays available during practice.`);
    } else if (error === interrupted || (shutdown.signal.aborted && (startupStep === prerequisiteStep || browserClose))) {
      console.log("Practice interrupted.");
    } else if (startupStep === prerequisiteStep) {
      console.error(error instanceof Error ? error.message : "Practice could not check local prerequisites.");
      process.exitCode = 1;
    } else if (error instanceof DevelopmentServerConflictError || error instanceof AcceptanceEnvFileError) {
      console.error(error.message);
      process.exitCode = 1;
    } else if (!check && !handoffReady && environment?.serverExited.aborted) {
      console.error("Practice startup failed. The local workspace stopped before owner handoff.");
      process.exitCode = 1;
    } else if (!check && !handoffReady && (practicePage?.isClosed() || browser?.isConnected() === false)) {
      console.log("Chromium closed before owner handoff.");
    } else if (!check && !handoffReady) {
      console.error(`Practice startup failed while ${startupStep}.`);
      process.exitCode = 1;
    } else {
      throw error;
    }
  } finally {
    ending = true;
    if (terminal) {
      terminal.signal.removeEventListener("abort", stopBeforeHandoff);
      terminal.stop();
      // The caller may leave the Windows stdin pipe open after a stop trigger.
      process.stdin.unref?.();
    }
    try {
      await cleanupFixtures([
        ["Chromium", closeBrowser],
        ["the local workspace", () => environment?.stop()],
        ["the in-memory photo store", () => blob?.stop()],
        ["the pending practice photo download", async () => { await savePracticePhoto; }],
        ["the pending practice text downloads", async () => { await Promise.all(pendingTextDownloads.keys()); }],
        practiceDownloadCleanup("the session download folder", sessionDownloadDirectory),
      ]);
    } catch (error) {
      if (!(error instanceof FixtureCleanupError)) throw error;
      cleanupFailed = true;
      reportCleanupFailure(error);
    } finally {
      process.off("SIGINT", requestStop);
      process.off("SIGTERM", requestStop);
      if (handoffReady) console.log("If you used Copy, replace the practice text on the system clipboard and clear its entries from clipboard history if enabled. Remove any practice files you saved elsewhere.");
    }
  }
  if (cleanupFailed) return;
  if (check && sessionDownloadDirectory) {
    await expect(access(sessionDownloadDirectory)).rejects.toMatchObject({ code: "ENOENT" });
    if (!process.exitCode && !shutdown.signal.aborted) console.log("Practice teardown removed the session JPEG and both approved text downloads.");
  }
  console.log(browser
    ? "Practice ended. Chromium closed and the session database, uploaded files and downloads were cleared."
    : "Practice ended. Local practice setup was cleared before Chromium opened.");
}

await main(process.argv.slice(2));
