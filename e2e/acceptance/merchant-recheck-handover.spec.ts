import { randomUUID } from "node:crypto";
import { test as acceptance, expect } from "../../test/e2e/fixtures";
import { sql, startEnvironment } from "../../test/e2e/environment";
import { copy } from "@/lib/copy";
import { signInCopy } from "../../components/auth/sign-in-copy";

const test = acceptance.extend({
  environment: [async ({}, runFixture) => {
    const environment = await startEnvironment(undefined, undefined, { incompleteInstagram: true });
    try { await runFixture(environment); } finally { await environment.stop(); }
  }, { scope: "worker", timeout: 240_000 }],
});
test.use({ trace: "off", screenshot: "off", video: "off" });

test("HK handover: recover the approved v2, then recheck on consent with Maps measured and Instagram withheld", async ({ page, merchant, environment }) => {
  test.setTimeout(360_000);
  const baseId = randomUUID();
  const placeId = `place-${baseId}`;
  const shareSlug = `report-${baseId.slice(0, 12)}`;
  const modules = {
    gbp: { status: "measured", score: 61, confidence: "medium", limitationCode: null, evidenceCollectedAt: null },
    ig: { status: "unavailable", score: null, confidence: "none", limitationCode: "IG_EVIDENCE_INCOMPLETE", evidenceCollectedAt: null },
  };
  const snapshot = {
    version: 2, market: "HK", locale: "en", businessName: "Fixture HK Café", industry: "coffee", district: "central",
    objective: "more_leads", placeId, instagramHandle: "fixturecafe.hk", instagramMatchProvenance: "manual_typed",
    placeMatchConfidence: "high", provider: "serpapi", manualEntry: false,
  };
  sql(environment.db, `
    UPDATE workspaces SET instagram_handle='fixturecafe.hk' WHERE id='${merchant.workspaceId}';
    UPDATE locations SET place_id='${placeId}',ig_handle='fixturecafe.hk' WHERE id='${merchant.locationId}';
    INSERT INTO audit_jobs(id,share_slug,workspace_id,location_id,region,place_id,ig_handle,business_name,status,created_at,completed_at,
      input_snapshot,module_results,score_coverage,scoring_version,raw_data)
    VALUES ('${baseId}','${shareSlug}','${merchant.workspaceId}','${merchant.locationId}','hk','${placeId}','fixturecafe.hk','Fixture HK Café',
      'partial',now()-interval '30 days',now()-interval '30 days','${JSON.stringify(snapshot)}',
      '${JSON.stringify(modules)}',0.35,'2026-08-16','{"gbp":{"rating":4.3,"reviews_count":18}}');
    INSERT INTO scan_snapshots(job_id,workspace_id,location_id,market,observed_at,scoring_version,coverage,module_states,metrics)
    VALUES ('${baseId}','${merchant.workspaceId}','${merchant.locationId}','hk',now()-interval '30 days','2026-08-16',0.35,
      '{"google_business":{"status":"measured","confidence":"medium","limitationCode":null,"score":61},"instagram":{"status":"unavailable","confidence":"none","limitationCode":"IG_EVIDENCE_INCOMPLETE","score":null}}','{"gbp.rating":4.3}');
  `);
  const results = `/en/owner/${merchant.slug}/insights?location=primary`;
  const task = `/en/owner/${merchant.slug}/actions/${merchant.actionId}`;
  await page.route("**/api/business/search", route => route.fulfill({ json: {
    outcome: "SUCCESS",
    candidates: [{ id: baseId, provider: "serpapi", name: "Fixture HK Café", alternateNames: [],
      address: "Fixture Road", permanentlyClosed: false, placeId, market: "HK", matchConfidence: "high" }],
  } }));
  await page.setViewportSize({ width: 375, height: 812 });
  const scan = copy.en.funnel.scan;
  await page.goto("/en/scan?market=hk&intent=review-response");
  await page.getByLabel(scan.businessLabel).fill("https://maps.app.goo.gl/kinnsoFixtureHK");
  await page.getByRole("button", { name: scan.searchButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: "Fixture HK Café" })).toBeVisible();
  await page.goto(`/en/r/${shareSlug}`);
  await expect(page.getByRole("heading", { name: "Fixture HK Café visibility report", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Score withheld: not enough independent evidence", exact: true })).toBeVisible();

  const auth = signInCopy.en;
  await environment.selectGoogleAccount(merchant.emails.owner);
  await environment.setFixtureFault("cancelled");
  await page.goto(results);
  await page.getByRole("button", { name: auth.google, exact: true }).click();
  await expect(page.getByText(auth.cancelled, { exact: true })).toBeVisible();
  await page.getByRole("link", { name: auth.retryEmail, exact: true }).click();
  await page.locator("#sign-in-email").fill(merchant.emails.owner);
  await page.getByRole("button", { name: auth.emailAction, exact: true }).click();
  await expect(page.locator("#sign-in-code")).toBeVisible();
  const inbox = (await (await fetch(`${environment.mail}/api/v1/messages`)).json()) as {
    messages: { To: { Address: string }[]; Text: string }[];
  };
  const code = inbox.messages.find(item => item.To.some(recipient => recipient.Address === merchant.emails.owner) &&
    /^\d{6}$/.test(item.Text))?.Text;
  expect(Boolean(code)).toBe(true);
  await page.locator("#sign-in-code").fill(code!);
  await page.getByRole("button", { name: auth.verifyCode, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/en/owner/${merchant.slug}/insights`));
  await expect(page.locator(".workspace-shell")).toBeVisible();

  async function saveVersion(body: string, baseVersionId?: string) {
    const response = await page.request.post(`/api/actions/${merchant.actionId}/versions`, {
      data: { body, ...(baseVersionId ? { base_version_id: baseVersionId } : {}) },
    });
    expect(response.status()).toBe(201);
    return await response.json() as { versionId: string; versionNo: number };
  }
  const first = await saveVersion("Thank you for writing a review.");
  const approvedBody = "Thank you for taking the time to share your feedback.";
  const second = await saveVersion(approvedBody, first.versionId);
  expect(second.versionNo).toBe(2);
  expect((await page.request.post(`/api/versions/${second.versionId}/approve`, { data: {} })).status()).toBe(200);
  sql(environment.db, `UPDATE workspace_usage SET approved_deliveries=2,allowance=3 WHERE workspace_id='${merchant.workspaceId}';`);
  const exportPath = `/api/versions/${second.versionId}/export`;
  let posts = 0;
  let committedStatus = 0;
  await page.route(`**${exportPath}*`, async route => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    if (posts > 1) return route.fallback();
    committedStatus = (await route.fetch()).status();
    return route.abort("failed");
  });
  await page.goto(`${task}?version=${second.versionId}&location=primary`);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    Object.defineProperty(document, "execCommand", { value: () => false, configurable: true });
  });
  const panel = page.locator(".approval-panel");
  await panel.getByRole("button", { name: "Copy text", exact: true }).click();
  await expect(panel.getByRole("status")).toContainText("Monthly usage 3 / 3");
  await expect(panel.getByRole("textbox", { name: "Text to copy" })).toHaveValue(approvedBody);
  expect(committedStatus).toBe(200);
  expect(posts).toBe(1);
  expect(sql(environment.db, `SELECT count(*) FROM deliveries WHERE counted AND version_id='${second.versionId}';`)).toBe("1");
  const third = await saveVersion("A newer draft with a different acknowledgement.", second.versionId);
  expect(third.versionNo).toBe(3);
  await page.goto(results);
  const receipt = page.locator(".delivered-work-card").getByRole("link", { name: "Reply to reviews" });
  await expect(receipt).toHaveAttribute("href", `${task}?version=${second.versionId}&location=primary`);
  await receipt.click();
  await expect(page.locator("#draft-content")).toHaveValue(approvedBody);
  sql(environment.db, `UPDATE workspaces SET tier='paid' WHERE id='${merchant.workspaceId}';`);
  await page.goto(results);
  await page.getByRole("button", { name: "Remind me monthly", exact: true }).click();
  await expect(page.getByText(/Next check due on/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Pause reminder", exact: true })).toBeVisible();
  expect(sql(environment.db, `SELECT count(*) FROM audit_jobs WHERE workspace_id='${merchant.workspaceId}';`)).toBe("1");
  await page.getByRole("button", { name: "Pause reminder", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remind me monthly", exact: true })).toBeVisible();

  const rescan = page.getByRole("button", { name: /Rescan|Scan again|Check this branch/i }).first();
  await expect(rescan).toBeEnabled();
  await rescan.click();
  const queued = page.waitForResponse(resp => resp.request().method() === "POST" &&
    new URL(resp.url()).pathname === `/api/workspaces/${merchant.workspaceId}/rescan`);
  await page.getByRole("button", { name: "I agree, rescan now", exact: true }).click();
  const response = await queued;
  expect(response.status()).toBe(201);
  const { jobId } = await response.json() as { jobId: string };
  await expect.poll(() => sql(environment.db, `SELECT status FROM audit_jobs WHERE id='${jobId}';`), { timeout: 120_000 })
    .toMatch(/^(done|partial)$/);
  expect(sql(environment.db, `SELECT module_results->'ig'->>'limitationCode' FROM audit_jobs WHERE id='${jobId}';`)).toBe("IG_EVIDENCE_INCOMPLETE");
  expect(sql(environment.db, `SELECT module_results->'gbp'->>'status' FROM audit_jobs WHERE id='${jobId}';`)).toBe("measured");
  expect(sql(environment.db, `SELECT count(*) FROM audit_findings WHERE job_id='${jobId}' AND finding_key='ig.story_highlights_missing';`)).toBe("0");
  expect(sql(environment.db, `SELECT count(*) FROM consent_records WHERE job_id='${jobId}';`)).toBe("1");
  expect(sql(environment.db, `SELECT enabled FROM rescan_reminders WHERE location_id='${merchant.locationId}';`)).toBe("f");
  await expect.poll(() => sql(environment.db, `SELECT count(*) FROM scan_diffs WHERE base_job_id='${baseId}' AND head_job_id='${jobId}';`)).toBe("1");
  await expect.poll(() => sql(environment.db, `SELECT count(*) FROM scan_snapshots WHERE job_id='${jobId}';`)).toBe("1");
  const observed = sql(environment.db, `SELECT observed_at::text FROM scan_snapshots WHERE job_id='${jobId}';`);
  const jobs = sql(environment.db, `SELECT count(*) FROM audit_jobs WHERE workspace_id='${merchant.workspaceId}';`);
  const notices = sql(environment.db, `SELECT count(*) FROM workspace_notifications WHERE workspace_id='${merchant.workspaceId}';`);
  sql(environment.db, `
    UPDATE scan_snapshots SET diff_id=NULL,comparable_to=NULL WHERE job_id='${jobId}';
    DELETE FROM scan_diffs WHERE head_job_id='${jobId}' AND base_job_id='${baseId}';`);
  await page.goto(results);
  await expect(page.getByRole("button", { name: "Remind me monthly", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Compare saved scans", exact: true }).click();
  await expect.poll(() => sql(environment.db, `SELECT count(*) FROM scan_diffs WHERE base_job_id='${baseId}' AND head_job_id='${jobId}';`)).toBe("1");
  await page.reload();
  await expect(page.getByRole("button", { name: "Compare saved scans", exact: true })).toHaveCount(0);
  expect(sql(environment.db, `SELECT observed_at::text FROM scan_snapshots WHERE job_id='${jobId}';`)).toBe(observed);
  expect(sql(environment.db, `SELECT count(*) FROM audit_jobs WHERE workspace_id='${merchant.workspaceId}';`)).toBe(jobs);
  expect(sql(environment.db, `SELECT count(*) FROM workspace_notifications WHERE workspace_id='${merchant.workspaceId}';`)).toBe(notices);
});
