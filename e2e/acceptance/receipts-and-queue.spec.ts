import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { test, expect, signIn } from "../../test/e2e/fixtures";
import { sql } from "../../test/e2e/environment";
import type { MerchantSeed } from "../../test/e2e/seed";

test.use({ trace: "off", screenshot: "off", video: "off" });

async function createVersion(page: Page, actionId: string, body: string, baseVersionId?: string): Promise<string> {
  const response = await page.request.post(`/api/actions/${actionId}/versions`, {
    data: { body, ...(baseVersionId ? { base_version_id: baseVersionId } : {}) },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).versionId as string;
}

async function approveVersion(page: Page, versionId: string): Promise<void> {
  const response = await page.request.post(`/api/versions/${versionId}/approve`, { data: {} });
  expect(response.status()).toBe(200);
}

function queueActionSql(
  merchant: MerchantSeed,
  input: { id: string; title: string; locationId?: string; score?: number; actionState?: string },
): string {
  const locationId = input.locationId ?? merchant.locationId;
  return `insert into actions(id,workspace_id,location_id,template_key,title,summary,evidence,priority,priority_score,priority_factors,effort_minutes,capability,dedupe_key,action_state,provided_inputs)
    values ('${input.id}','${merchant.workspaceId}','${locationId}','review-response',
      '{"en":"${input.title}","zh-HK":"${input.title}","zh-TW":"${input.title}"}','{}','{}','high',${input.score ?? 10},'[]',10,'Live','${input.id}','${input.actionState ?? "recommended"}','{}');`;
}

function versionRowSql(merchant: MerchantSeed, actionId: string, approval: "draft" | "changes_requested"): string {
  return `insert into output_versions(workspace_id,action_id,version_no,body,author_type,approval_state)
    values ('${merchant.workspaceId}','${actionId}',1,'Local queue fixture','user','${approval}');`;
}

test("QA21 recovers a denied Task copy and download locally without another delivery", async ({ page, merchant, environment }) => {
  await signIn(page, environment, merchant, "owner");
  const body = "Thank you for the detailed visit note. We passed it to the kitchen team.";
  const version = await createVersion(page, merchant.actionId, body);
  await approveVersion(page, version);
  sql(environment.db, `insert into workspace_usage(workspace_id,period,approved_deliveries,allowance)
    select id,to_char(now() at time zone timezone,'YYYY-MM'),2,3 from workspaces where id='${merchant.workspaceId}'
    on conflict (workspace_id,period) do update set approved_deliveries=2,allowance=3;`);
  let exportPosts = 0;
  page.on("request", request => {
    if (request.method() === "POST" && new URL(request.url()).pathname === `/api/versions/${version}/export`) exportPosts += 1;
  });
  await page.goto(`/en/owner/${merchant.slug}/actions/${merchant.actionId}?location=primary&version=${version}`);
  const panel = page.locator(".approval-panel");
  await expect(panel.getByRole("button", { name: "Copy text", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
  });
  await panel.getByRole("button", { name: "Copy text", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Export counted. Copy again at no extra cost. Monthly usage 3 / 3");
  await expect(panel.getByRole("textbox", { name: "Text to copy" })).toHaveValue(body);
  await expect(panel.getByRole("button", { name: "Copy again", exact: true })).toBeEnabled();
  expect(exportPosts).toBe(1);
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("3");
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted;`)).toBe("1");
  expect(sql(environment.db, `select count(*) from audit_events where workspace_id='${merchant.workspaceId}' and event='action.copy_follow_up_recorded';`)).toBe("0");

  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => { (window as Window & { copiedFixture?: string }).copiedFixture = text; } },
    });
  });
  const reminder = page.waitForResponse(response => response.url().endsWith("/copy-follow-up") && response.request().method() === "POST");
  await panel.getByRole("button", { name: "Copy again", exact: true }).click();
  expect((await reminder).status()).toBe(200);
  await expect(panel.getByRole("status")).toContainText("Text copied.");
  expect(await page.evaluate(() => (window as Window & { copiedFixture?: string }).copiedFixture)).toBe(body);
  expect(exportPosts).toBe(1);
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("3");

  await page.evaluate(() => {
    const original = URL.createObjectURL.bind(URL);
    (window as Window & { restoreDownload?: () => void }).restoreDownload = () => { URL.createObjectURL = original; };
    URL.createObjectURL = () => { throw new Error("fixture download denied"); };
  });
  await page.locator(".owner-workflow-disclosure > summary").click();
  await page.locator(".owner-workflow-disclosure").getByRole("button", { name: /^Download/ }).click();
  await expect(panel.getByRole("status")).toContainText("No additional delivery counted.");
  await expect(panel.getByRole("button", { name: "Start download again", exact: true })).toBeEnabled();
  expect(exportPosts).toBe(2);
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("3");
  await page.evaluate(() => { (window as Window & { restoreDownload?: () => void }).restoreDownload?.(); });
  const retriedDownload = page.waitForEvent("download");
  await panel.getByRole("button", { name: "Start download again", exact: true }).click();
  const download = await retriedDownload;
  expect(download.suggestedFilename()).toBe("review-response-v1.md");
  expect(await readFile((await download.path())!, "utf8")).toContain(body);
  expect(exportPosts).toBe(2);
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted;`)).toBe("1");
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("3");
});

test("QA22 opens the delivered v1 from Results and notices after v2 exists and refuses a stale version", async ({ page, merchant, environment }) => {
  await signIn(page, environment, merchant, "owner");
  const firstBody = "Version one was approved and delivered for this branch.";
  const newerBody = "Version two is a newer unapproved draft that must stay separate.";
  const first = await createVersion(page, merchant.actionId, firstBody);
  await approveVersion(page, first);
  const exported = await page.request.post(`/api/versions/${first}/export`, {
    data: { mode: "copy", idempotency_key: randomUUID(), locale: "en" },
  });
  expect(exported.status()).toBe(200);
  expect(await exported.json()).toMatchObject({ counted: true });
  const newer = await createVersion(page, merchant.actionId, newerBody, first);
  const target = `/en/owner/${merchant.slug}/actions/${merchant.actionId}?version=${first}&location=primary`;
  await page.goto(`/en/owner/${merchant.slug}/insights?location=primary`);
  const resultLink = page.locator(".delivered-work-card").getByRole("link", { name: "Reply to reviews" });
  await expect(resultLink).toHaveAttribute("href", target);
  await resultLink.click();
  await expect(page).toHaveURL(new RegExp(`/en/owner/${merchant.slug}/actions/${merchant.actionId}\\?version=${first}&location=primary`));
  await expect(page.locator("#draft-content")).toHaveValue(firstBody);
  await expect(page.locator("body")).not.toContainText(newerBody);

  await page.goto(`/en/owner/${merchant.slug}/settings/notifications?location=primary`);
  const notice = page.getByRole("link", { name: /Confirmed text ready/ }).first();
  await expect(notice).toHaveAttribute("href", target);
  await notice.click();
  await expect(page).toHaveURL(new RegExp(`/en/owner/${merchant.slug}/actions/${merchant.actionId}\\?version=${first}&location=primary`));
  await expect(page.locator("#draft-content")).toHaveValue(firstBody);
  await expect(page.locator("body")).not.toContainText(newerBody);

  await page.goto(`/en/owner/${merchant.slug}/actions/${merchant.actionId}?location=primary&version=${randomUUID()}`);
  await expect(page.getByTestId("invalid-action-version")).toBeVisible();
  await expect(page.getByTestId("invalid-action-version")).toContainText("This version is unavailable.");
  await expect(page.locator("#draft-content")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(newerBody);
  expect(exported.status()).toBe(200);
  expect(newer).toMatch(/^[a-f0-9-]{36}$/);
});

test("QA23 two tabs count once while unapproved, stale and wrong-role exports have no effect", async ({ page, merchant, environment }) => {
  await signIn(page, environment, merchant, "owner");
  const first = await createVersion(page, merchant.actionId, "First approved version for two tabs.");
  await approveVersion(page, first);
  const versionUrl = `/en/owner/${merchant.slug}/actions/${merchant.actionId}?location=primary&version=${first}`;
  await page.goto(versionUrl);
  await page.locator(".owner-workflow-disclosure > summary").click();
  const second = await page.context().newPage();
  await second.goto(versionUrl);
  await second.locator(".owner-workflow-disclosure > summary").click();
  let exportPosts = 0;
  for (const tab of [page, second]) {
    tab.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === `/api/versions/${first}/export`) exportPosts += 1;
    });
  }
  const firstButton = page.locator(".owner-workflow-disclosure").getByRole("button", { name: "Download text file", exact: true });
  await expect(firstButton).toBeEnabled();
  const firstDownload = page.waitForEvent("download");
  await firstButton.click();
  await firstDownload;
  expect(exportPosts).toBe(1);
  const secondPanel = second.locator(".approval-panel");
  const secondButton = second.locator(".owner-workflow-disclosure").getByRole("button", { name: "Download text file", exact: true });
  await expect(secondButton).toBeEnabled();
  await secondButton.click();
  await expect(secondPanel.getByRole("status")).toContainText("Export recorded. One delivery counted.");
  expect(exportPosts).toBe(1);
  const retriedDownload = second.waitForEvent("download");
  await secondPanel.getByRole("button", { name: "Start download again", exact: true }).click();
  await retriedDownload;
  expect(exportPosts).toBe(1);
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("1");
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted;`)).toBe("1");
  expect(sql(environment.db, `select count(*) from workspace_notifications where workspace_id='${merchant.workspaceId}' and kind='delivery.exported';`)).toBe("1");
  await second.close();

  const newer = await createVersion(page, merchant.actionId, "Unapproved second version.", first);
  const unapproved = await page.request.post(`/api/versions/${newer}/export`, {
    data: { mode: "copy", idempotency_key: randomUUID() },
  });
  expect(unapproved.status()).toBe(409);
  await approveVersion(page, newer);
  const stale = await page.request.post(`/api/versions/${first}/export`, {
    data: { mode: "export", idempotency_key: randomUUID() },
  });
  expect(stale.status()).toBe(409);
  expect((await page.request.post("/api/auth/sign-out")).status()).toBe(200);
  await signIn(page, environment, merchant, "viewer");
  const viewer = await page.request.post(`/api/versions/${newer}/export`, {
    data: { mode: "copy", idempotency_key: randomUUID() },
  });
  expect(viewer.status()).toBe(403);
  expect(sql(environment.db, `select approved_deliveries from workspace_usage where workspace_id='${merchant.workspaceId}';`)).toBe("1");
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and counted;`)).toBe("1");
  expect(sql(environment.db, `select count(*) from deliveries where workspace_id='${merchant.workspaceId}' and version_id='${newer}';`)).toBe("0");
});

test("QA24 Home and the paginated approval queue agree across scopes and label changes separately", async ({ page, merchant, environment }) => {
  await signIn(page, environment, merchant, "owner");
  const base = `/en/owner/${merchant.slug}`;
  const queueSeed = [versionRowSql(merchant, merchant.actionId, "draft")];
  const changes = randomUUID();
  queueSeed.push(queueActionSql(merchant, { id: changes, title: "Changes requested task", score: 99 }));
  queueSeed.push(versionRowSql(merchant, changes, "changes_requested"));
  for (let index = 0; index < 26; index += 1) {
    const id = randomUUID();
    queueSeed.push(queueActionSql(merchant, { id, title: `Draft ready batch ${index + 1}` }));
    queueSeed.push(versionRowSql(merchant, id, "draft"));
  }
  const generating = randomUUID();
  queueSeed.push(queueActionSql(merchant, { id: generating, title: "Generating task", score: 90 }));
  queueSeed.push(`insert into action_runs(workspace_id,action_id,agent_key,state) values ('${merchant.workspaceId}','${generating}','review_reply','running');`);
  const closed = randomUUID();
  queueSeed.push(queueActionSql(merchant, { id: closed, title: "Closed task", score: 98, actionState: "completed" }));
  const otherBranch = randomUUID();
  queueSeed.push(queueActionSql(merchant, { id: otherBranch, title: "Other branch draft", locationId: merchant.otherLocationId, score: 95 }));
  queueSeed.push(versionRowSql(merchant, otherBranch, "draft"));
  sql(environment.db, queueSeed.join("\n"));

  await page.goto(`${base}?location=primary`);
  const waitingCount = page.locator(".home-v2-month dl > div").filter({ hasText: "waiting" }).locator("dd");
  await expect(waitingCount).toHaveText("28");
  await page.goto(`${base}/actions?view=awaiting_approval&location=primary`);
  await expect(page.locator(".action-card")).toHaveCount(25);
  const changesCard = page.locator(".action-card", { hasText: "Changes requested task" });
  await expect(changesCard.getByText("Changes requested", { exact: true })).toBeVisible();
  await expect(page.locator(".action-card", { hasText: "Generating task" })).toHaveCount(0);
  await expect(page.locator(".action-card", { hasText: "Closed task" })).toHaveCount(0);
  const next = page.locator(".queue-pages").getByRole("link", { name: "Next page" });
  await expect(next).toBeVisible();
  await next.click();
  await expect(page.locator(".action-card")).toHaveCount(3);
  await expect(page.locator(".action-card", { hasText: "Generating task" })).toHaveCount(0);
  await expect(page.locator(".action-card", { hasText: "Closed task" })).toHaveCount(0);
  expect(sql(environment.db, `select count(*) from actions where workspace_id='${merchant.workspaceId}' and action_state not in ('completed','dismissed','cancelled','expired');`)).toBe("30");

  expect((await page.request.post("/api/auth/sign-out")).status()).toBe(200);
  await signIn(page, environment, merchant, "manager");
  await page.goto(`${base}/actions?view=awaiting_approval&location=all`);
  await expect(page.locator(".action-card")).toHaveCount(1);
  await expect(page.locator(".action-card")).toContainText("Other branch draft");
  await expect(page.getByText("Changes requested task", { exact: true })).toHaveCount(0);
});
