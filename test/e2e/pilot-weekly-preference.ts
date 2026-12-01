import type { Page } from "@playwright/test";
import { sql, type AcceptanceEnvironment } from "./environment";
import { expect, waitForPageReady } from "./fixtures";
import type { MerchantSeed } from "./seed";

export async function checkPilotWeeklyPreference(page: Page, environment: AcceptanceEnvironment, merchant: MerchantSeed) {
  await page.goto(`/zh-HK/owner/${merchant.slug}/settings/notifications`);
  await waitForPageReady(page);

  const weekly = page.locator("#my-weekly-task");
  const myEmails = page.locator("form", { has: weekly });
  const save = myEmails.getByRole("button", { name: "儲存偏好設定", exact: true });
  const endpoint = `${environment.app}/api/workspaces/${merchant.workspaceId}/my-mail-preferences`;
  const unconfirmed = myEmails.getByRole("alert");
  const confirmation = myEmails.getByRole("status");
  const savedPreference = () => sql(environment.db, `select m.mail_weekly_task::text || ':' || m.mail_locale
    from workspace_members m join app_users u on u.id=m.user_id
    where m.workspace_id='${merchant.workspaceId}' and u.email='${merchant.emails.owner}';`);
  const weeklyRows = () => sql(environment.db, `select count(*)::text from mail_outbox
    where workspace_id='${merchant.workspaceId}' and kind='weekly_task';`);

  await expect(weekly).toHaveAttribute("aria-checked", "false");
  await expect(myEmails).toContainText("每星期最多一封");
  expect(weeklyRows(), "Weekly outbox should start empty").toBe("0");

  // The first opt-in commits, but the owner changes their mind before seeing a receipt.
  let committedStatus: number | undefined;
  const releaseResponse = Promise.withResolvers<void>();
  await page.route(endpoint, async route => {
    try {
      const response = await route.fetch({ maxRedirects: 0, timeout: 15_000 });
      committedStatus = response.status();
      await releaseResponse.promise;
    } catch {
      // The receipt assertion below reports a failed local request.
    } finally {
      await route.abort("failed").catch(() => {});
    }
  }, { times: 1 });
  const failedRequest = page.waitForEvent("requestfailed", {
    predicate: request => request.url() === endpoint && request.method() === "PATCH", timeout: 30_000,
  });
  try {
    await weekly.press("Space");
    await save.focus();
    await page.keyboard.press("Enter");
    await expect(save).toHaveAttribute("aria-disabled", "true");
    await expect(save).toBeFocused();
    await expect(weekly).toBeDisabled();
    await page.keyboard.press("Enter");
  } finally {
    releaseResponse.resolve();
  }
  expect((await failedRequest).postDataJSON()).toEqual({ weeklyTask: true, locale: "zh-HK" });
  expect(committedStatus).toBe(200);
  expect(savedPreference()).toBe("true:zh-HK");
  await expect(unconfirmed).toHaveText(/未能確認電郵偏好有冇儲存/);
  await expect(confirmation).toHaveCount(0);
  await expect(save).toBeFocused();
  expect(weeklyRows()).toBe("0");

  // Turning it off matches the original page value, so a genuine save requires the uncertain key.
  for (const enabled of [false, true, false]) {
    await weekly.click();
    const pilotNote = myEmails.getByText(/試行期間/);
    if (enabled) await expect(pilotNote).toBeVisible();
    else await expect(pilotNote).toHaveCount(0);
    await expect(save).toBeEnabled();
    const [response] = await Promise.all([
      page.waitForResponse(candidate => candidate.url() === endpoint && candidate.request().method() === "PATCH", { timeout: 15_000 }),
      save.press("Enter"),
    ]);
    expect(response.status()).toBe(200);
    expect(response.request().postDataJSON()).toEqual({ weeklyTask: enabled, locale: "zh-HK" });
    expect(savedPreference()).toBe(`${enabled}:zh-HK`);
    await expect(confirmation).toHaveText("通知偏好設定已儲存。");
    await expect(unconfirmed).toHaveCount(0);
    await page.reload();
    await waitForPageReady(page);
    await expect(weekly).toHaveAttribute("aria-checked", String(enabled));
    expect(weeklyRows(), `Saving the weekly preference as ${enabled} should leave the outbox empty`).toBe("0");
  }
}
