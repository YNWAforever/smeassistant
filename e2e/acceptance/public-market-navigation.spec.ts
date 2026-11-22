import { test, expect, waitForHydration } from "../../test/e2e/fixtures";
import { copy, LOCALE_NAMES } from "@/lib/copy";

// Two owned fixture scans provide persisted report markets, reused across locales.
const reports = new Map<string, string>();

// Click real navigation controls: a direct visit to a market URL cannot detect
// the market being dropped by the link that got the merchant there.
for (const locale of ["en", "zh-HK", "zh-TW"] as const) {
  for (const market of ["hk", "tw"] as const) {
    test(`${locale} preserves ${market} through plans, scan, footer and language navigation`, async ({ page }) => {
      const t = copy[locale];
      const price = market === "tw" ? "NT$2,800" : "HK$888";
      await page.goto(`/${locale}`);
      await page.locator(`#market-${market}`).click();
      await expect(page.locator(".pl-price")).toContainText(price);
      await page.getByRole("link", { name: t.site.pricing.all, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/pricing\\?market=${market}$`));
      await expect(page.locator(".pricing-featured .price")).toContainText(price);
      await page.locator("main").getByRole("link", { name: t.pricingPage.plans.free.cta, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${locale}/scan\\?market=${market}$`));
      await page.locator("#scan-business").fill("Market continuity fixture");
      await page.getByRole("button", { name: t.funnel.scan.manualEntry, exact: true }).click();
      await page.getByRole("button", { name: t.funnel.scan.continue, exact: true }).click();
      await expect(page.locator(`#market-${market}`)).toBeChecked();
      if (!reports.has(market)) {
        for (const field of ["#scan-industry", "#scan-district"]) {
          await page.locator(field).click();
          await page.getByRole("option").first().click();
        }
        await page.locator("#objective-understand_performance").click();
        await page.getByRole("button", { name: t.funnel.scan.continue, exact: true }).click();
        await page.getByRole("button", { name: t.funnel.scan.continue, exact: true }).click();
        await page.getByRole("checkbox", { name: t.funnel.scan.consentTitle }).check();
        await page.getByRole("button", { name: t.funnel.scan.start, exact: true }).click();
        await expect(page).toHaveURL(/\/r\/[^/]+$/, { timeout: 120_000 });
        reports.set(market, new URL(page.url()).pathname.split("/r/")[1]);
      }
      await page.locator("footer").getByRole("link", { name: t.site.footer.pricing, exact: true }).click();
      await expect(page.locator(".pricing-featured .price")).toContainText(price);
      await page.locator("header .brand-lockup").click();
      await expect(page.locator(`#market-${market}`)).toBeChecked();
      const nextLocale = locale === "en" ? "zh-TW" : "en";
      await page.locator(".header-locale").getByRole("combobox").click();
      await page.getByRole("option", { name: LOCALE_NAMES[nextLocale], exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${nextLocale}\\?market=${market}$`));
      await expect(page.locator(".pl-price")).toContainText(price);
      await page.reload();
      await waitForHydration(page);
      await expect(page.locator(`#market-${market}`)).toBeChecked();
      await page.setViewportSize({ width: 375, height: 812 });
      const menu = page.getByRole("button", { name: copy[nextLocale].site.nav.openMenu, exact: true });
      await menu.click();
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible();
      await sheet.getByRole("link", { name: copy[nextLocale].site.nav.freeScan, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/${nextLocale}/scan\\?market=${market}$`));
      // Unlock takes market from the persisted job, independent of UI language.
      await page.goto(`/${locale}/unlock/${reports.get(market)}`);
      await expect(page.locator(`#unlock-channel-${market === "tw" ? "line" : "whatsapp"}`)).toBeVisible();
      await expect(page.locator(`#unlock-channel-${market === "tw" ? "whatsapp" : "line"}`)).toHaveCount(0);
      await expect(page.locator("#unlock-channel-email")).toBeVisible();
      await page.goto(`/${locale}/unlock/${reports.get(market)}?market=${market === "tw" ? "hk" : "tw"}`);
      await expect(page.locator(`#unlock-channel-${market === "tw" ? "line" : "whatsapp"}`)).toBeVisible();
      await expect(page.locator(`#unlock-channel-${market === "tw" ? "whatsapp" : "line"}`)).toHaveCount(0);
    });
  }
}
