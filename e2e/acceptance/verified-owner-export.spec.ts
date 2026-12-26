import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { request as apiRequest, type APIRequestContext, type Page } from "@playwright/test";
import { copy } from "@/lib/copy";
import { deliveryCopy } from "@/lib/copy-delivery";
import { test, expect, signIn, waitForHydration } from "../../test/e2e/fixtures";
import { sql, type AcceptanceEnvironment } from "../../test/e2e/environment";
import { seedMerchant, type MerchantSeed } from "../../test/e2e/seed";

type OwnerLocale = "zh-HK" | "zh-TW";

async function signInWithEmailCode(page: Page, environment: AcceptanceEnvironment, merchant: MerchantSeed, locale: OwnerLocale) {
  const home = `/${locale}/owner/${merchant.slug}`;
  const messages = async () => {
    const inbox = await (await fetch(`${environment.mail}/api/v1/messages`)).json() as { messages: { ID: string; To: { Address: string }[] }[] };
    return inbox.messages;
  };
  const previous = new Set((await messages()).map((message) => message.ID));
  await page.goto(`/${locale}/owner/sign-in?returnTo=${encodeURIComponent(home)}`);
  await page.locator("#sign-in-email").fill(merchant.emails.owner);
  await page.getByRole("button", { name: locale === "zh-HK" ? "寄出登入驗證碼" : "寄送登入驗證碼", exact: true }).click();
  let code = "";
  await expect(async () => {
    const message = (await messages()).find((item) => !previous.has(item.ID) && item.To.some((recipient) => recipient.Address === merchant.emails.owner));
    expect(message).toBeDefined();
    const email = await (await fetch(`${environment.mail}/api/v1/message/${message!.ID}`)).json() as { Text: string };
    code = email.Text;
    expect(code).toMatch(/^\d{6}$/);
  }).toPass({ timeout: 15_000 });
  await page.getByLabel("六位驗證碼", { exact: true }).fill(code);
  await page.getByRole("button", { name: "驗證並繼續", exact: true }).click();
  await expect(page).toHaveURL(`${environment.app}${home}`, { timeout: 75_000 });
  await expect(page.locator(".workspace-shell")).toBeVisible();
  expect(sql(environment.db, `select count(*) from workspace_members where workspace_id='${merchant.workspaceId}' and email='${merchant.emails.owner}' and role='owner' and accepted_at is not null;`)).toBe("1");
}

async function saveVersion(request: APIRequestContext, actionId: string, body: string, baseVersionId: string | null) {
  const response = await request.post(`/api/actions/${actionId}/versions`, { data: { body, base_version_id: baseVersionId } });
  expect(response.status()).toBe(201);
  return (await response.json() as { versionId: string }).versionId;
}

async function exportDenial(request: APIRequestContext, versionId: string, status: number, error: string) {
  const response = await request.post(`/api/versions/${versionId}/export`, { data: { mode: "export", idempotency_key: randomUUID() } });
  expect(response.status()).toBe(status);
  expect(await response.json()).toEqual({ error });
}

function ledger(environment: AcceptanceEnvironment, workspaceId: string) {
  return JSON.parse(sql(environment.db, `select json_build_object(
    'exports', (select count(*) from deliveries where workspace_id='${workspaceId}' and mode='export'),
    'counted', (select count(*) from deliveries where workspace_id='${workspaceId}' and counted),
    'used', (select coalesce(sum(approved_deliveries),0) from workspace_usage where workspace_id='${workspaceId}'),
    'published', (select count(*) from deliveries where workspace_id='${workspaceId}' and mode='publish')
  );`));
}

for (const { market, locale } of [{ market: "hk", locale: "zh-HK" }, { market: "tw", locale: "zh-TW" }] as const) {
  test(`${market}: verified owner approves and downloads the exact version twice in ${locale}`, async ({ page, environment }) => {
    const merchant = await seedMerchant(environment, market);
    const text = copy[locale].action;
    const body = `${market === "hk" ? "多謝" : "謝謝"} — ${market.toUpperCase()} fixture.`;
    const actionPath = `/${locale}/owner/${merchant.slug}/actions/${merchant.actionId}`;
    await signInWithEmailCode(page, environment, merchant, locale);
    const versionId = await saveVersion(page.request, merchant.actionId, body, null);
    await page.goto(actionPath);
    await expect(page.locator("#draft-content")).toHaveValue(body);
    await exportDenial(page.request, versionId, 409, "not_approved");
    expect(ledger(environment, merchant.workspaceId)).toEqual({ exports: 0, counted: 0, used: 0, published: 0 });

    await page.locator(".approval-panel").getByRole("button", { name: text.approval.approve, exact: true }).click();
    const approve = page.waitForResponse((response) => response.url().endsWith(`/api/versions/${versionId}/approve`) && response.request().method() === "POST");
    await page.getByRole("dialog").getByRole("button", { name: text.approval.approve, exact: true }).click();
    expect((await approve).status()).toBe(200);
    expect(sql(environment.db, `select count(*) from output_versions v join workspace_members m on m.workspace_id=v.workspace_id and m.user_id=v.approved_by where v.id='${versionId}' and v.approval_state='approved' and m.role='owner';`)).toBe("1");

    const exportPath = `/api/versions/${versionId}/export`;
    let exportPosts = 0;
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === exportPath) exportPosts += 1;
    });
    await page.locator("details.owner-workflow-disclosure > summary").click();
    const [response, firstDownload] = await Promise.all([
      page.waitForResponse(result => result.url().endsWith(exportPath) && result.request().method() === "POST"),
      page.waitForEvent("download"),
      page.getByRole("button", { name: text.delivery.exportApproved, exact: true }).click(),
    ]);
    expect(response.status()).toBe(200);
    const firstReceipt = await response.json() as { deliveryId: string };
    expect(firstReceipt).toMatchObject({ counted: true, usage: { approved_deliveries: 1, allowance: 3 } });
    expect(firstReceipt.deliveryId).toMatch(/^[0-9a-f-]{36}$/);

    const [restored] = await Promise.all([
      page.waitForResponse(result => result.url().endsWith(`${exportPath}?mode=export`) && result.request().method() === "GET"),
      page.reload(),
    ]);
    await waitForHydration(page);
    expect(restored.status()).toBe(200);
    expect(await restored.json()).toMatchObject({
      versionId, mode: "export", receipt: { deliveryId: firstReceipt.deliveryId, counted: false, receiptCounted: true },
    });
    const [secondDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.locator(".approval-panel").getByRole("button", { name: deliveryCopy[locale].retryDownload, exact: true }).click(),
    ]);
    for (const download of [firstDownload, secondDownload]) {
      expect(download.suggestedFilename()).toBe("review-response-v1.md");
      expect(await readFile((await download.path())!, "utf8")).toBe(body);
    }
    expect(exportPosts).toBe(1);
    expect(ledger(environment, merchant.workspaceId)).toEqual({ exports: 1, counted: 1, used: 1, published: 0 });
    expect(sql(environment.db, `select version_id from deliveries where id='${firstReceipt.deliveryId}';`)).toBe(versionId);

    const edited = await saveVersion(page.request, merchant.actionId, `${body} Edited.`, versionId);
    await exportDenial(page.request, edited, 409, "not_approved");
    expect((await page.request.post("/api/auth/sign-out")).status()).toBe(200);
    await page.goto(actionPath);
    await expect(page).toHaveURL(/\/owner\/sign-in\?/);
    await expect(page.locator("#draft-content")).toHaveCount(0);
    await exportDenial(page.request, versionId, 401, "unauthenticated");
    expect(ledger(environment, merchant.workspaceId)).toEqual({ exports: 1, counted: 1, used: 1, published: 0 });
  });
}

test("signed-in HK and TW owners cannot export each other's approved versions", async ({ page, environment }) => {
  const hk = await seedMerchant(environment, "hk");
  const tw = await seedMerchant(environment, "tw");
  await signIn(page, environment, hk);
  const hkVersion = await saveVersion(page.request, hk.actionId, "Private HK fixture draft.", null);
  expect((await page.request.post(`/api/versions/${hkVersion}/approve`, { data: {} })).status()).toBe(200);
  expect((await page.request.post("/api/auth/sign-out")).status()).toBe(200);

  await signIn(page, environment, tw);
  const twVersion = await saveVersion(page.request, tw.actionId, "Private TW fixture draft.", null);
  expect((await page.request.post(`/api/versions/${twVersion}/approve`, { data: {} })).status()).toBe(200);
  await page.goto(`/zh-TW/owner/${hk.slug}/actions/${hk.actionId}`);
  await expect(page).toHaveURL(`${environment.app}/zh-TW/owner/select-workspace?denied=${hk.slug}`);
  await expect(page.locator("#draft-content")).toHaveCount(0);
  await exportDenial(page.request, hkVersion, 403, "forbidden");
  expect((await page.request.post("/api/auth/sign-out")).status()).toBe(200);

  await signInWithEmailCode(page, environment, hk, "zh-HK");
  await page.goto(`/zh-HK/owner/${tw.slug}/actions/${tw.actionId}`);
  await expect(page).toHaveURL(`${environment.app}/zh-HK/owner/select-workspace?denied=${tw.slug}`);
  await expect(page.locator("#draft-content")).toHaveCount(0);
  await exportDenial(page.request, twVersion, 403, "forbidden");
  for (const merchant of [hk, tw]) {
    expect(ledger(environment, merchant.workspaceId)).toEqual({ exports: 0, counted: 0, used: 0, published: 0 });
  }
});

test("a removed manager cannot export from an otherwise valid session", async ({ page, browser, merchant, environment }) => {
  await signIn(page, environment, merchant);
  const versionId = await saveVersion(page.request, merchant.actionId, "Authorized fixture draft.", null);
  const managerId = sql(environment.db, `select id from workspace_members where workspace_id='${merchant.workspaceId}' and role='manager';`);
  const ownerRequest = await apiRequest.newContext({ baseURL: environment.app, storageState: await page.context().storageState() });
  const managerContext = await browser.newContext({ baseURL: environment.app });
  try {
    await managerContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === environment.app ? route.continue() : route.abort("blockedbyclient"),
    );
    const managerPage = await managerContext.newPage();
    await signIn(managerPage, environment, merchant, "manager");
    await exportDenial(managerPage.request, versionId, 403, "forbidden");
    expect((await ownerRequest.patch(`/api/workspaces/${merchant.workspaceId}/members/${managerId}`, {
      data: { location_scope: [merchant.locationId] },
    })).status()).toBe(200);
    expect((await managerPage.request.post(`/api/versions/${versionId}/approve`, { data: {} })).status()).toBe(200);
    expect((await ownerRequest.delete(`/api/workspaces/${merchant.workspaceId}/members?memberId=${managerId}`)).status()).toBe(200);
    await managerPage.goto(`/en/owner/${merchant.slug}/actions/${merchant.actionId}`);
    await expect(managerPage).toHaveURL(`${environment.app}/en/owner/select-workspace?denied=${merchant.slug}`);
    await expect(managerPage.locator("#draft-content")).toHaveCount(0);
    await exportDenial(managerPage.request, versionId, 403, "forbidden");
    expect(ledger(environment, merchant.workspaceId)).toEqual({ exports: 0, counted: 0, used: 0, published: 0 });
  } finally {
    await managerContext.close();
    await ownerRequest.dispose();
  }
});
