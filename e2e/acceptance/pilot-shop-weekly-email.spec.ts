import { test, expect, signIn } from "../../test/e2e/fixtures";
import { sql } from "../../test/e2e/environment";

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
test("pilot restaurant owner enables the weekly email and reaches the photo tool", async ({ page, merchant, environment }) => {
  sql(environment.db, `update workspaces set business_name='錦汶館', industry='餐飲' where id='${merchant.workspaceId}';`);

  await signIn(page, environment, merchant);
  const base = `/zh-HK/owner/${merchant.slug}`;

  // --- Settings → Notifications → My emails: the weekly switch and its honest notes.
  await page.goto(`${base}/settings/notifications`);
  const weekly = page.locator("#my-weekly-task");
  await expect(weekly).toBeVisible();
  await expect(weekly).toHaveAttribute("aria-checked", "false");
  const myEmails = page.locator("form", { has: page.locator("#my-weekly-task") });
  await expect(myEmails).toContainText("每星期最多一封");

  await weekly.click();
  // Opting in is not a promise of mail during the pilot, and the copy says so.
  await expect(myEmails).toContainText("試行期間");
  await myEmails.getByRole("button", { name: "儲存偏好設定" }).click();

  // The preference is written on the server, not just held in the component:
  // read it from the database, then prove a reload reads it back.
  await expect
    .poll(() =>
      sql(
        environment.db,
        `select coalesce(m.mail_weekly_task::text,'missing') from workspace_members m join app_users u on u.id=m.user_id where m.workspace_id='${merchant.workspaceId}' and u.email='${merchant.emails.owner}';`,
      ),
    )
    .toBe("true");
  await page.reload();
  await expect(page.locator("#my-weekly-task")).toHaveAttribute("aria-checked", "true");
  // Closed default: the preference exists, but nothing was enqueued for a shop.
  expect(sql(environment.db, `select count(*)::text from mail_outbox where workspace_id='${merchant.workspaceId}' and kind='weekly_task';`)).toBe("0");

  // --- Tasks → New: a food shop sees menu translation in the third slot, plus the photo tool.
  await page.goto(`${base}/actions/new?location=primary`);
  const goals = page.locator(".create-tabs > .goal-card-grid .goal-card h2");
  await expect(goals.nth(2)).toHaveText("將餐牌餸名譯成英文");

  const tools = page.locator(".create-visual-tools");
  await expect(tools).toContainText("幫舖頭張相執一執");
  await expect(tools.getByRole("link").nth(0)).toHaveAttribute("href", "https://aip.fimmick.com/zh-HK/agents/ai-image-editor-PRO-multi-photo");
  await expect(tools.getByRole("link").nth(0)).toContainText("會喺新分頁開啟");

  await tools.getByRole("link").nth(1).click();
  await expect(page).toHaveURL(`${environment.app}${base}/business/assets?location=primary`);
});
