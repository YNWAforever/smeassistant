import { randomUUID } from "node:crypto";
import { test as acceptance, expect, restrictToLoopback, signIn } from "../../test/e2e/fixtures";
import { sql, startEnvironment } from "../../test/e2e/environment";
import { seedMerchant } from "../../test/e2e/seed";

const test = acceptance.extend({
  environment: [async ({}, runFixture) => {
    const environment = await startEnvironment(undefined, undefined, { googleReply: true });
    try { await runFixture(environment); } finally { await environment.stop(); }
  }, { scope: "worker", timeout: 240_000 }],
});
test.use({ trace: "off", screenshot: "off", video: "off" });

test("QA38 and QA45: choose the older identical review, reject its stale draft and reconcile one test send after reload", async ({ page, environment }) => {
  test.setTimeout(420_000);
  for (const locale of ["zh-TW", "en"]) {
    await page.goto(`/${locale}/pricing?market=tw`);
    const growth = page.locator(".pricing-featured");
    await expect(growth.locator(".price")).toContainText("NT$2,800");
    await expect(growth.locator(".pricing-contact a")).toHaveAttribute("href", "https://line.me/R/ti/p/@kinnso-fixture-local");
  }
  const merchant = await seedMerchant(environment, "tw");
  const hk = await seedMerchant(environment, "hk");
  const placeId = `place-${randomUUID()}`;
  const olderDate = "2026-11-12T12:00:00Z";
  const baseId = randomUUID();
  const historicalInput = {
    version: 2, market: "TW", locale: "zh-TW", businessName: "Fixture salon",
    industry: "salon", district: "taipei", objective: "better_visibility", placeId,
    instagramHandle: "old.salon", instagramMatchProvenance: "manual_typed", placeMatchConfidence: "high",
  };
  const fixture = environment.googleReply!.seed(placeId, [
    { rating: "FOUR", date: "2026-11-15T12:00:00Z", excerpt: "Fixture review" },
    { rating: "THREE", date: olderDate, excerpt: "Fixture review" },
  ]);
  const old = fixture.reviews[1];
  sql(environment.db, `
    UPDATE locations SET place_id='${placeId}' WHERE id='${merchant.locationId}';
    UPDATE locations SET ig_handle='old.salon' WHERE id='${merchant.locationId}';
    UPDATE workspaces SET tier='paid',instagram_handle='old.salon' WHERE id='${merchant.workspaceId}';
    UPDATE workspace_members SET email='${merchant.emails.owner}',
      user_id=(SELECT id FROM app_users WHERE email='${merchant.emails.owner}'),accepted_at=now()
      WHERE workspace_id='${hk.workspaceId}' AND role='owner';
    UPDATE locations SET ig_handle='hk.cafe' WHERE id='${hk.locationId}';
    UPDATE workspaces SET instagram_handle='hk.cafe' WHERE id='${hk.workspaceId}';
    INSERT INTO workspace_usage(workspace_id,period,approved_deliveries,allowance)
    SELECT id,to_char(now() AT TIME ZONE timezone,'YYYY-MM'),0,CASE WHEN tier='paid' THEN NULL ELSE 3 END FROM workspaces
    WHERE id IN ('${merchant.workspaceId}','${hk.workspaceId}');
    INSERT INTO oauth_connections(workspace_id,provider,account_ref,access_token_encrypted,scopes,status)
    VALUES ('${hk.workspaceId}','google_gbp','locations/hk-fixture','fixture-not-decrypted',ARRAY['https://www.googleapis.com/auth/business.manage'],'active');
    INSERT INTO oauth_connections(workspace_id,provider,account_ref,access_token_encrypted,scopes,status)
    VALUES ('${merchant.workspaceId}','google_gbp','${fixture.locationName}','fixture-not-decrypted',ARRAY['https://www.googleapis.com/auth/business.manage'],'active');
    INSERT INTO audit_jobs(id,workspace_id,location_id,region,place_id,ig_handle,business_name,status,created_at,completed_at,
      input_snapshot,module_results,score_coverage,scoring_version,raw_data)
    VALUES ('${baseId}','${merchant.workspaceId}','${merchant.locationId}','tw','${placeId}','old.salon','Fixture salon','partial',
      now()-interval '31 days',now()-interval '31 days','${JSON.stringify(historicalInput)}',
      '{"gbp":{"status":"measured","score":67,"confidence":"medium"}}',0.35,'2026-08-16','{"gbp":{"rating":4.2}}');
    INSERT INTO scan_snapshots(job_id,workspace_id,location_id,market,observed_at,scoring_version,coverage,module_states,metrics)
    VALUES ('${baseId}','${merchant.workspaceId}','${merchant.locationId}','tw',now()-interval '31 days','2026-08-16',0.35,
      '{"google_business":{"status":"measured","confidence":"medium","limitationCode":null,"score":67}}','{"gbp.rating":4.2}');
  `);
  await signIn(page, environment, merchant);
  await page.goto(`/zh-TW/owner/${merchant.slug}/business/integrations?location=primary`);
  const handle = page.locator("#instagram-handle");
  await expect(handle).toHaveValue("old.salon");
  await handle.fill("current.salon");
  const savedHandle = page.waitForResponse(resp => resp.request().method() === "POST" &&
    new URL(resp.url()).pathname === `/api/workspaces/${merchant.workspaceId}/instagram-handle`);
  await page.locator(".instagram-handle-form button[type=submit]").click();
  expect((await savedHandle).status()).toBe(200);
  await page.goto(`/en/owner/${merchant.slug}/business/integrations?location=primary`);
  await expect(page.locator("#instagram-handle")).toHaveValue("current.salon");
  expect(sql(environment.db, `SELECT market FROM workspaces WHERE id='${merchant.workspaceId}';`)).toBe("tw");
  await page.goto(`/en/owner/${merchant.slug}/insights?location=primary`);
  await page.getByRole("button", { name: /Rescan|Scan again|Check this branch/i }).first().click();
  const rescanning = page.waitForResponse(resp => resp.request().method() === "POST" &&
    new URL(resp.url()).pathname === `/api/workspaces/${merchant.workspaceId}/rescan`);
  await page.getByRole("button", { name: "I agree, rescan now" }).click();
  const admitted = await rescanning;
  expect(admitted.status()).toBe(201);
  const { jobId } = await admitted.json() as { jobId: string };
  await expect.poll(() => sql(environment.db, `SELECT status FROM audit_jobs WHERE id='${jobId}';`), { timeout: 120_000 })
    .toMatch(/^(done|partial)$/);
  expect(sql(environment.db, `SELECT region||':'||coalesce(input_snapshot->>'instagramHandle','') FROM audit_jobs WHERE id='${jobId}';`)).toBe("tw:current.salon");
  expect(sql(environment.db, `SELECT input_snapshot->>'instagramHandle' FROM audit_jobs WHERE id='${baseId}';`)).toBe("old.salon");
  expect(sql(environment.db, `SELECT count(*) FROM consent_records WHERE job_id='${jobId}' AND granted;`)).toBe("1");
  const action = `/en/owner/${merchant.slug}/actions/${merchant.actionId}?location=primary`;
  await page.goto(action);

  async function selectOlderAndSave() {
    await page.getByRole("button", { name: "Draft a reply to one review" }).click();
    await expect(page.getByRole("radio")).toHaveCount(2);
    await expect(page.getByRole("radio").first()).not.toBeChecked();
    await page.locator("label", { has: page.locator(`time[datetime="${olderDate}"]`) }).getByRole("radio").check();
    const saved = page.waitForResponse(resp => resp.request().method() === "POST" && new URL(resp.url()).pathname === `/api/actions/${merchant.actionId}/versions`);
    await page.getByRole("button", { name: "Save as draft", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const { versionId } = await response.json() as { versionId: string };
    expect(sql(environment.db, `SELECT review_name='${old.name}' FROM review_reply_bindings WHERE version_id='${versionId}';`)).toBe("t");
    await expect(page).toHaveURL(new RegExp(`[?&]version=${versionId}`));
    return versionId;
  }
  const staleVersion = await selectOlderAndSave();
  old.changeRating("TWO");
  const stale = await page.request.post(`/api/versions/${staleVersion}/approve`, { data: {} });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toEqual({ error: "review_binding_changed" });
  expect(old.sends()).toBe(0);
  const currentVersion = await selectOlderAndSave();
  const approval = await page.request.post(`/api/versions/${currentVersion}/approve`, { data: {} });
  expect(approval.status()).toBe(200);
  expect(old.sends()).toBe(0);
  const copy = await page.request.post(`/api/versions/${currentVersion}/export`, {
    data: { mode: "copy", idempotency_key: randomUUID() },
  });
  expect(copy.status()).toBe(200);
  await page.reload();
  await expect(page.getByRole("button", { name: "Send test reply" })).toBeVisible();

  old.loseResponse();
  const intent = { reviewName: old.name, idempotencyKey: randomUUID(), confirmVersionNo: 2 };
  const requested = await page.request.post(`/api/versions/${currentVersion}/publish`, { data: intent });
  expect(requested.status()).toBe(200);
  const pending = await requested.json() as { deliveryId: string; state: string; counted: boolean };
  expect(pending).toMatchObject({ state: "publishing", counted: false });
  expect(old.sends()).toBe(1);
  const statusPath = `/api/deliveries/${pending.deliveryId}/reconcile`;
  expect(await (await page.request.post(statusPath)).json()).toMatchObject({ state: "publishing", reason: "too_soon" });
  sql(environment.db, `UPDATE deliveries SET created_at=now()-interval '65 seconds' WHERE id='${pending.deliveryId}';`);
  expect(await (await page.request.post(statusPath)).json()).toMatchObject({ state: "publishing", counted: false });
  expect(await (await page.request.post(statusPath)).json()).toMatchObject({ state: "published", counted: false });
  await page.reload();
  await expect(page.getByText("Test reply verified", { exact: true }).first()).toBeVisible();
  expect(old.sends()).toBe(1);
  expect(fixture.reviews[0].sends()).toBe(0);
  expect(sql(environment.db, `SELECT count(*) FROM deliveries WHERE version_id='${currentVersion}' AND counted;`)).toBe("1");
  expect(sql(environment.db, `SELECT count(*) FROM workspace_notifications WHERE workspace_id='${merchant.workspaceId}' AND title->>'en'='Test reply verified';`)).toBe("1");
  expect(sql(environment.db, `SELECT instagram_handle FROM workspaces WHERE id='${hk.workspaceId}';`)).toBe("hk.cafe");
  expect(sql(environment.db, `SELECT account_ref FROM oauth_connections WHERE workspace_id='${hk.workspaceId}' AND status='active';`)).toBe("locations/hk-fixture");

  for (const role of ["viewer", "manager"] as const) {
    const context = await page.context().browser()!.newContext({ baseURL: environment.app });
    try {
      await restrictToLoopback(context);
      const tab = await context.newPage();
      if (role === "manager") {
        sql(environment.db, `UPDATE workspace_members SET location_scope=ARRAY['${merchant.locationId}']::uuid[]
          WHERE workspace_id='${merchant.workspaceId}' AND role='manager';`);
      }
      await signIn(tab, environment, merchant, role);
      if (role === "manager") {
        sql(environment.db, `UPDATE workspace_members SET accepted_at=NULL
          WHERE workspace_id='${merchant.workspaceId}' AND role='manager';`);
      }
      expect((await tab.request.post(statusPath)).status()).toBe(403);
      expect((await tab.request.post(`/api/versions/${currentVersion}/publish`, { data: intent })).status()).toBe(403);
    } finally { await context.close(); }
  }
  expect(old.sends()).toBe(1);
});
