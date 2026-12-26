import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { test as acceptance, expect, signIn } from "../../test/e2e/fixtures";
import { sql, startEnvironment } from "../../test/e2e/environment";
import { copy } from "@/lib/copy";
import { scanEntryCopy } from "@/lib/copy-scan-entry";
import { t } from "@/lib/i18n";

const test = acceptance.extend({
  environment: [async ({}, runFixture) => {
    const env = await startEnvironment(undefined, undefined, { claimVerification: true });
    try { await runFixture(env); } finally { await env.stop(); }
  }, { scope: "worker", timeout: 240_000 }],
});
test.use({ trace: "off", screenshot: "off", video: "off" });

const MAPS_URL = "https://maps.app.goo.gl/fixtureBranchB04";
const candidate = {
  id: "merchant-b04", provider: "serpapi", name: "Fixture Branch B04", alternateNames: [],
  address: "Fixture Road", permanentlyClosed: false, placeId: "ChIJ_b04_branch",
  market: "TW", matchConfidence: "high",
};

function noOverflowStyle(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test("QA17 mobile scan keeps one source, shows wrong business after results, then manual preserves intent", async ({ page, environment }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const c = copy.en.funnel.scan;
  await page.route("**/api/business/search", route => route.fulfill({ json: { outcome: "SUCCESS", candidates: [candidate] } }));
  await page.goto("/en/scan?market=tw&intent=review-response");
  const field = page.getByLabel(c.businessLabel, { exact: true });
  await expect(field).toHaveCount(1);
  await expect(page.locator("#scan-maps-url")).toHaveCount(0);
  await field.fill("Fixture Café");
  await field.fill(MAPS_URL);
  await expect(field).toHaveValue(MAPS_URL);
  expect(await page.locator(".flow-card input").count()).toBe(1);
  await page.getByRole("button", { name: c.searchButton, exact: true }).click();
  await expect(page.getByRole("heading", { name: candidate.name })).toBeVisible();
  const wrong = page.getByRole("button", { name: scanEntryCopy.en.wrongBusiness, exact: true });
  await expect(wrong).toBeVisible();
  await wrong.click();
  await expect(page.getByRole("heading", { name: candidate.name })).toHaveCount(0);
  await expect(field).toHaveValue(MAPS_URL);
  await page.getByRole("button", { name: c.manualEntry, exact: true }).click();
  await expect(field).toHaveValue("");
  await expect(page.getByText(c.manualTitle)).toBeVisible();
  await field.fill("Fixture Taipei Branch");
  await page.getByRole("button", { name: c.continue, exact: true }).click();
  await expect(page.locator("#market-tw")).toBeChecked();
  for (const selector of ["#scan-industry", "#scan-district"]) {
    await page.locator(selector).click();
    await page.getByRole("option").first().click();
  }
  await page.getByRole("button", { name: c.continue, exact: true }).click();
  await page.getByRole("button", { name: c.continue, exact: true }).click();
  await page.getByRole("checkbox", { name: c.consentTitle }).check();
  const started = page.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/api/scan/start"), { timeout: 120_000 });
  await page.getByRole("button", { name: c.start, exact: true }).click();
  const response = await started;
  expect(response.status()).toBe(200);
  const { jobId } = (await response.json()) as { jobId: string };
  const scanning = new RegExp(`/en/scanning/${jobId}`);
  const navigated = await page.waitForURL(scanning, { timeout: 15_000, waitUntil: "commit" }).then(() => true, () => false);
  if (!navigated) test.info().annotations.push({ type: "dev-navigation-fallback", description: "scanning" });
  const row = JSON.parse(sql(environment.db, `select row_to_json(j) from (select business_name,region,input_snapshot from audit_jobs where id='${jobId}') j;`)) as {
    business_name: string; region: string; input_snapshot: Record<string, unknown>;
  };
  expect(row.business_name).toBe("Fixture Taipei Branch");
  expect(row.region).toBe("tw");
  expect(row.input_snapshot).toMatchObject({
    locale: "en", market: "TW", businessName: "Fixture Taipei Branch",
    manualEntry: true, mapsUrl: "", intent: "review-response",
  });
  expect(await noOverflowStyle(page)).toBeLessThanOrEqual(1);
});

test("QA18 closed pricing routes each market contact or shows honest unavailable without sign-up", async ({ page }) => {
  const expected = {
    hk: process.env.NEXT_PUBLIC_HK_WHATSAPP_NUMBER
      ? `https://wa.me/${process.env.NEXT_PUBLIC_HK_WHATSAPP_NUMBER.replace(/^\+/, "")}` : null,
    tw: process.env.NEXT_PUBLIC_TW_LINE_URL ?? null,
  };
  const prices = { hk: "HK$888", tw: "NT$2,800" };
  for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
    for (const market of ["hk", "tw"] as const) {
      await page.goto(`/${locale}/pricing?market=${market}`);
      const pc = copy[locale].pricingPage;
      const growth = page.locator(".pricing-featured");
      await expect(growth.locator(".price")).toContainText(prices[market]);
      await expect(growth).toContainText(t(locale, "commercial.notOpen"));
      await expect(page.locator('a[href*="/owner/sign-in?plan=growth"], a[href*="/owner/sign-in?plan=multi"]')).toHaveCount(0);
      const multi = page.locator(".pricing-card").filter({ hasText: pc.plans.multi.title });
      const href = expected[market];
      if (href) {
        await expect(growth.locator(".pricing-contact a")).toHaveText(pc.plans.growth.contactCta);
        await expect(growth.locator(".pricing-contact a")).toHaveAttribute("href", href);
        await expect(multi.locator(".pricing-contact a")).toHaveText(pc.plans.multi.cta);
        await expect(multi.locator(".pricing-contact a")).toHaveAttribute("href", href);
        await expect(growth.locator('[data-contact-gate="blocked"]')).toHaveCount(0);
      } else {
        await expect(growth).toContainText(pc.contactUnavailable);
        await expect(growth.locator(".pricing-contact a")).toHaveCount(0);
        await expect(growth.locator('[data-contact-gate="blocked"]')).toBeVisible();
        await expect(multi.locator(".pricing-contact a")).toHaveCount(0);
        await expect(multi.getByRole("status")).toContainText(pc.contactUnavailable);
      }
      expect(await noOverflowStyle(page)).toBeLessThanOrEqual(1);
    }
  }
});

test("QA17 late verification conflicts recover by keyboard with the exact branch at 200% zoom", async ({ page, merchant, environment }) => {
  const id = randomUUID(), place = `place-${id}`, slug = `claim-${id.slice(0, 12)}`;
  sql(environment.db, `
    DELETE FROM locations WHERE id='${merchant.otherLocationId}';
    UPDATE locations SET place_id='${place}' WHERE id='${merchant.locationId}';
    INSERT INTO audit_jobs(id,share_slug,business_name,place_id,region,status)
      VALUES ('${id}','${slug}','Fixture eligible branch','${place}','hk','done');`);
  await signIn(page, environment, merchant);
  await page.setViewportSize({ width: 640, height: 1024 });
  let status = 409;
  await page.route("**/api/oauth/google/claim/start?**", route => route.fulfill({ status, json: { error: "fixture-refusal" } }));
  for (const next of [409, 422]) {
    status = next;
    await page.goto(`/en/owner/onboarding?claim=${slug}`);
    await page.evaluate(() => { document.documentElement.style.zoom = "2"; });
    const verify = page.getByRole("link", { name: copy.en.onboarding.google.action, exact: true });
    await verify.focus();
    await page.keyboard.press("Enter");
    const alert = page.getByRole("alert").filter({ hasText: "Check this branch and your access before trying again" });
    await expect(alert).toContainText("Check this branch and your access before trying again");
    await expect(alert).toBeFocused();
    await expect(alert).not.toContainText("fixture-refusal");
    await expect(page.getByRole("link", { name: "View scan report" })).toHaveAttribute("href", `/en/r/${slug}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  expect(sql(environment.db, `SELECT count(*) FROM audit_jobs WHERE id='${id}' AND workspace_id IS NULL;`)).toBe("1");
});

test("QA19 long branch onboarding survives locales and 375, desktop and 320 widths", async ({ page, merchant, environment }) => {
  const id = randomUUID();
  const slug = `entry-${id.slice(0, 12)}`;
  const longName = "香港銅鑼灣軒尼詩道五百五十五號地舖好味茶餐廳旗艦分店";
  sql(environment.db, `insert into audit_jobs(id,share_slug,business_name,district,region,status,input_snapshot)
    values ('${id}','${slug}','${longName}','灣仔','hk','done','{"address":"軒尼詩道五百五十五號地舖"}');`);
  await signIn(page, environment, merchant);
  for (const locale of ["zh-HK", "en", "zh-TW"] as const) {
    for (const width of [375, 1280, 320]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${locale}/owner/onboarding?claim=${slug}`);
      await expect(page.getByRole("heading", { name: new RegExp(longName) })).toBeVisible();
      await expect(page.getByRole("link", { name: copy[locale].onboarding.google.action, exact: true })).toHaveCount(0);
      await expect(page.locator("form.field-stack")).toBeVisible();
      expect(await noOverflowStyle(page)).toBeLessThanOrEqual(1);
      await expect(page.getByRole("button", { name: copy[locale].accessRequest.form.submit, exact: true })).toHaveCount(1);
    }
  }
});
