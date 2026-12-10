import { test, expect, signIn } from "../../test/e2e/fixtures";
import { sql } from "../../test/e2e/environment";
import { checkPilotWeeklyPreference } from "../../test/e2e/pilot-weekly-preference";
import { setPilotRestaurant } from "../../test/e2e/seed";

/**
 * The pilot shop, end to end, in the owner's own language.
 *
 * The fixture workspace is reshaped into the pilot restaurant (錦汶館, food
 * industry, Hong Kong) so this exercises the shop shape the pilot actually runs:
 * a food-business Create screen and the Chinese interface. It proves the two
 * owner-facing Phase 21 surfaces work together on a real shop, and that the
 * closed default really is closed — opting in writes the preference but
 * enqueues nothing while the weekly pass is off.
 */
test("pilot restaurant owner can opt in and out of weekly email and reach the photo tool", async ({ page, merchant, environment }) => {
  setPilotRestaurant(environment, merchant);

  await signIn(page, environment, merchant);
  const base = `/zh-HK/owner/${merchant.slug}`;

  await checkPilotWeeklyPreference(page, environment, merchant);

  // --- Tasks → New: a food shop sees menu translation in the third slot, plus the photo tool.
  await page.goto(`${base}/actions/new?location=primary`);
  const goals = page.locator(".create-tabs > .goal-card-grid .goal-card h2");
  await expect(goals.nth(2)).toHaveText("將餐牌餸名譯成英文");

  const tools = page.locator(".create-visual-tools");
  await expect(tools).toContainText("幫舖頭張相執一執");
  await expect(tools.getByRole("link").nth(0)).toHaveAttribute("href", "https://aip.fimmick.com/zh-HK/agents/ai-image-editor-PRO-multi-photo");
  await expect(tools.getByRole("link").nth(0)).toContainText("會喺新分頁開啟");

  await tools.getByRole("link").nth(1).click();
  await expect(page).toHaveURL(`${environment.app}${base}/business/assets?upload=photo&location=primary`);
  const upload = page.getByRole("dialog");
  const file = upload.locator("#asset-file");
  const description = upload.locator("#asset-alt");
  const kind = upload.locator("#asset-kind");
  const destination = upload.locator("#asset-location");
  await expect(file).toBeVisible();
  await expect(destination).toHaveText("Primary");
  await file.setInputFiles({ name: "earlier-note.pdf", mimeType: "application/pdf", buffer: Buffer.from("Cancelled upload fixture") });
  await description.fill("之前嗰份文件");
  await kind.click();
  await page.getByRole("option", { name: "文件", exact: true }).click();
  await expect(kind).toHaveText("文件");
  await destination.click();
  await page.getByRole("option", { name: "Other", exact: true }).click();
  await expect(destination).toHaveText("Other");
  await upload.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page).toHaveURL(`${environment.app}${base}/business/assets?location=primary`);
  await expect(upload).toHaveCount(0);

  await page.getByRole("button", { name: "加相或餐牌", exact: true }).click();
  await expect(file).toHaveValue("");
  await expect(description).toHaveValue("");
  await expect(kind).toHaveText("相片");
  await expect(destination).toHaveText("Primary");
});

test("phone owner writes a review request, reopens the saved draft and opts in to weekly email", async ({ page, merchant, environment }) => {
  setPilotRestaurant(environment, merchant);
  await page.setViewportSize({ width: 375, height: 812 });
  await signIn(page, environment, merchant);
  const base = `/zh-HK/owner/${merchant.slug}`;
  await page.goto(base);
  const tasks = page.locator(".mobile-bottom-nav").getByRole("link", { name: "待辦", exact: true });
  await tasks.click();
  await page.locator(`a[href^="${base}/actions/new"]:visible`).first().click();
  await page.getByText("其他寫法", { exact: true }).click();
  await page.getByRole("button", { name: /邀請近期顧客留下 Google 評論/ }).click();
  const objective = "今個星期想邀請街坊留言";
  await page.getByLabel("有冇嘢想補充？（可以唔填）").fill(objective);
  const [created] = await Promise.all([
    page.waitForResponse(r => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/actions"),
    page.getByRole("button", { name: "自己寫草稿", exact: true }).click(),
  ]);
  expect(created.status()).toBe(201);
  expect(created.request().postDataJSON().run).toBe(false);
  const { actionId } = await created.json();
  expect(actionId).toMatch(/^[a-f0-9-]{36}$/);
  const draft = page.locator("#draft-content");
  const body = "多謝你支持小店。歡迎分享你嘅體驗。";
  await expect(draft).toBeEditable();
  await draft.fill(body);
  await page.locator(".draft-editor-card").getByRole("button", { name: "儲存手動修改為新版本", exact: true }).click();
  await expect(draft).toHaveAttribute("readonly", "");
  await tasks.click();
  const card = page.getByRole("article").filter({ hasText: objective });
  await card.locator(`a[href^="${base}/actions/${actionId}"]`).click();
  await expect(draft).toHaveValue(body);
  expect(sql(environment.db, `select author_type || ':' || approval_state from output_versions where action_id='${actionId}'`)).toBe("user:draft");
  expect(sql(environment.db, `select count(*) from action_runs where action_id='${actionId}'`)).toBe("0");
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted`)).toBe("0");

  await page.locator(".account-button:visible").click();
  await page.getByRole("link", { name: "設定", exact: true }).click();
  await page.locator(`a[href="${base}/settings/notifications"]`).click();
  const weekly = page.locator("#my-weekly-task");
  await expect(weekly).toHaveAttribute("aria-checked", "false");
  await weekly.click();
  const form = page.locator("form", { has: weekly });
  await form.getByRole("button", { name: "儲存偏好設定", exact: true }).click();
  await expect(form.getByRole("status")).toHaveText("通知偏好設定已儲存。");
  await page.reload();
  await expect(weekly).toHaveAttribute("aria-checked", "true");
});

test("pilot Assets offers a branch manager only their assigned upload location", async ({ page, merchant, environment }) => {
  await signIn(page, environment, merchant, "manager");
  const assets = `/en/owner/${merchant.slug}/business/assets`;
  const add = page.getByRole("button", { name: "Add photo or menu", exact: true });
  await page.goto(`${assets}?location=all`);
  await expect(add).toBeDisabled();
  await page.goto(`${assets}?location=primary&upload=photo`);
  await expect(add).toBeDisabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto(`${assets}?location=other&upload=photo`);
  const location = page.getByRole("dialog").getByRole("combobox", { name: "Location", exact: true });
  await expect(location).toHaveText("Other");
  await location.click();
  await expect(page.getByRole("option")).toHaveText(["Other"]);
});
