import { readFile } from "node:fs/promises";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, signIn, test, waitForHydration } from "../../test/e2e/fixtures";
import { seedMerchant, type MerchantSeed } from "../../test/e2e/seed";
import { studioCampaignCopy } from "../../lib/copy-studio-campaign";
import { studioText } from "../../lib/studio/copy";
import { sql } from "../../test/e2e/environment";

const markets = {
  hk: { price: 88, amount: "HK$88", currency: "HKD", timeZone: "Asia/Hong_Kong", channel: "google", label: "Google Business" },
  tw: { price: 180, amount: "NT$180", currency: "TWD", timeZone: "Asia/Taipei", channel: "instagram", label: "Instagram" },
} as const;

async function confirmLunch(page: Page, merchant: MerchantSeed, market: keyof typeof markets) {
  const { price, amount, currency, timeZone } = markets[market];
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone });
  const response = await page.request.post(`/api/workspaces/${merchant.workspaceId}/offers`, { data: {
    title: "Weekday lunch", details: "Rice bowl and tea for one", terms: "Dine in only", price_amount: price, currency,
    valid_from: day(0), valid_until: day(14), location_id: merchant.locationId, claims: [], prohibited_terms: [],
  } });
  expect(response.status()).toBe(201);
  const { offer } = await response.json();
  const confirmed = await page.request.post(`/api/offers/${offer.id}/confirm`, { data: { expected_revision: offer.revision } });
  expect(confirmed.status()).toBe(200);
  const body = `Weekday lunch for ${amount}. Dine in only from ${day(0)} to ${day(14)}. Book at the counter.`;
  return { offerId: offer.id as string, body };
}

async function setLunchOutput(llm: string, body: string | null) {
  const response = await fetch(`${llm}/output`, { method: "POST", body: JSON.stringify(body === null ? null : {
    title: "Lunch", body, facts_used: [], facts_needed: [], warnings: [], acceptance_criteria: [],
  }) });
  expect(response.ok).toBe(true);
}

async function fillLunchBrief(page: Page, merchant: MerchantSeed, market: keyof typeof markets) {
  const t = studioCampaignCopy.en;
  const { amount, channel } = markets[market];
  await page.goto(`/en/owner/${merchant.slug}?location=primary`);
  await page.getByRole("link", { name: t.starter, exact: true }).click();
  const brief = page.getByRole("region", { name: t.title });
  await expect(brief).toBeVisible({ timeout: 35_000 });
  await waitForHydration(page);
  await expect(brief).toContainText(amount);
  await expect(brief).toContainText("Dine in only");
  const goal = "Fill quiet tables at lunch";
  await brief.getByLabel(t.goal).fill(goal);
  await brief.getByLabel(t.bookingInstruction).fill("Book at the counter");
  await brief.getByRole("radio", { name: t[channel] }).check();
  const voice = brief.getByRole("combobox", { name: t.voice });
  if (await voice.count()) await voice.selectOption("warm");
  const prepare = brief.getByRole("button", { name: t.prepare });
  await expect(prepare).toBeEnabled();
  return { goal, prepare };
}

async function checkOwnerReport(page: Page, turn: Locator, db: string, merchant: MerchantSeed,
  market: keyof typeof markets, versionId: string, reminderId: string, info: TestInfo) {
  const question = { name: "Did you post this version?", exact: true };
  const posting = turn.getByTestId("studio-campaign-posting");
  const details = `Primary · ${markets[market].label} · Version 2`;
  const reports = () => sql(db, `SELECT output_version_id, source, retracted_at IS NOT NULL
    FROM action_applications WHERE workspace_id='${merchant.workspaceId}'`);
  const button = (name: string) => posting.getByRole("button", { name, exact: true });
  const reported = posting.getByText("Posted · reported by you", { exact: true });
  await expect(posting.getByRole("heading", question)).toBeVisible();
  await expect(page.getByRole("heading", question)).toHaveCount(1);
  await expect(posting.getByText(details, { exact: true })).toBeVisible();
  for (const name of ["I posted it", "Not yet", "Later"]) await expect(button(name)).toBeEnabled();
  await expect(reported).toHaveCount(0);
  expect(reports()).toBe("");
  if (process.env.STUDIO_LAYOUT_CHECK === "1") {
    await posting.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("posting.png") });
  }

  async function report(tab: Page, target: Locator) {
    await expect(target.getByText(details, { exact: true })).toBeVisible();
    const applied = tab.waitForResponse(r => r.url().endsWith("/applied") && r.request().method() === "POST");
    await target.getByRole("button", { name: "I posted it", exact: true }).click();
    const posted = await applied;
    expect(posted.status()).toBe(201);
    expect(posted.request().postDataJSON()).toEqual({ output_version_id: versionId });
    return posted.url();
  }

  let reportUrl: string;
  if (market === "hk") {
    const answer = page.waitForResponse(r => r.url().endsWith("/copy-follow-up") && r.request().method() === "POST");
    await button("Later").click();
    const saved = await answer;
    expect(saved.status()).toBe(200);
    expect(saved.request().postDataJSON()).toMatchObject({
      versionId, expectedRecordId: reminderId, decision: "later",
    });
    const manual = posting.getByText("Report posting", { exact: true });
    await expect(manual).toBeVisible();
    await page.reload();
    await waitForHydration(page);
    await expect(manual).toBeVisible();
    await expect(page.getByRole("heading", question)).toHaveCount(0);
    await expect(reported).toHaveCount(0);
    expect(reports()).toBe("");
    await manual.click();
    reportUrl = await report(page, posting);
  } else {
    // Answer the download reminder on Today without losing the original Studio tab.
    const today = await page.context().newPage();
    try {
      await today.setViewportSize(page.viewportSize()!);
      await today.goto(new URL(`/en/owner/${merchant.slug}?location=primary`, page.url()).href);
      await waitForHydration(today);
      const card = today.getByTestId("home-copy-followup");
      await expect(card.getByRole("heading", question)).toBeVisible();
      if (process.env.STUDIO_LAYOUT_CHECK === "1") {
        await card.scrollIntoViewIfNeeded();
        await today.screenshot({ path: info.outputPath("today.png") });
      }
      expect(reports()).toBe("");
      reportUrl = await report(today, card);
      await expect(today.getByRole("heading", question)).toHaveCount(0);
    } finally {
      await today.close();
    }
    await page.reload();
    await waitForHydration(page);
  }

  await expect(button("Correct report")).toBeVisible();
  await expect(reported).toBeVisible();
  await expect(posting.getByText(details, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", question)).toHaveCount(0);
  expect(reports()).toBe(`${versionId}|owner_asserted|f`);

  await button("Correct report").click();
  await expect(posting.getByRole("alert")).toContainText("Withdraw all posting reports for this task, including earlier versions?");
  if (process.env.STUDIO_LAYOUT_CHECK === "1") {
    await posting.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("correction.png") });
  }
  const withdrawn = page.waitForResponse(r => r.url() === reportUrl && r.request().method() === "DELETE");
  await button("Withdraw reports").click();
  const correction = await withdrawn;
  expect(correction.status()).toBe(200);
  expect(await correction.json()).toMatchObject({ retracted: 1 });
  await expect(posting.getByText("Posting status unknown", { exact: true })).toBeVisible();
  await page.reload();
  await expect(posting.getByText("Posting status unknown", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", question)).toHaveCount(0);
  await expect(reported).toHaveCount(0);
  expect(reports()).toBe(`${versionId}|owner_asserted|t`);
}

test.describe("Owner Studio guided promotion", () => {
  test.skip(process.env.CONVERSATION_STUDIO_ENABLED !== "true", "Requires enabled Studio on an isolated local fixture");
  test("HK · Primary · a workspace viewer and an unlisted owner have no campaign entry or offer details", async ({ page, environment }) => {
    const t = studioCampaignCopy.en;
    for (const role of ["owner", "viewer"] as const) {
      const merchant = await seedMerchant(environment, "hk", role === "viewer" ? "campaign" : undefined);
      await signIn(page, environment, merchant, role);
      const base = `/en/owner/${merchant.slug}`;
      await expect(page.getByRole("link", { name: t.starter, exact: true })).toHaveCount(0);
      await page.goto(`${base}/conversation?new=1&ask=promote_offer&location=primary`);
      await waitForHydration(page);
      await expect(page.getByRole("region", { name: t.title })).toHaveCount(0);
      await page.context().clearCookies();
    }
  });

  test("HK · a scoped manager can plan in Other but cannot see Primary's offer", async ({ page, environment }) => {
    const merchant = await seedMerchant(environment, "hk", "campaign");
    await signIn(page, environment, merchant);
    await confirmLunch(page, merchant, "hk");
    await page.context().clearCookies();
    await signIn(page, environment, merchant, "manager");
    const base = `/en/owner/${merchant.slug}`;
    await page.goto(`${base}?location=other`);
    const t = studioCampaignCopy.en;
    await page.getByRole("link", { name: t.starter, exact: true }).click();
    const brief = page.getByRole("region", { name: t.title });
    await expect(brief).toBeVisible({ timeout: 35_000 });
    await expect(brief).toContainText(t.no_offers);
    await expect(brief.getByRole("button", { name: t.plan })).toBeVisible();
    await expect(brief.getByText("Weekday lunch")).toHaveCount(0);
    await expect(brief.getByRole("link", { name: t.openOffers })).toHaveAttribute("href", /location=other/);
    await page.goto(`${base}/conversation?new=1&ask=promote_offer&location=primary`);
    await expect(page.getByText("Weekday lunch")).toHaveCount(0);
    await expect(page.getByRole("button", { name: t.prepare })).toHaveCount(0);
  });

  for (const market of ["hk", "tw"] as const) {
    const { channel, label, amount } = markets[market];
    const journey = market === "hk" ? "campaign can be revised, reviewed, delivered and reported without leaving Studio"
      : "campaign can be revised, reviewed, delivered and reported from Today, then corrected in Studio";
    test(`${journey} · owner · Primary · ${market.toUpperCase()} · ${label} · ${amount}`, async ({ page, environment }, info) => {
      const merchant = await seedMerchant(environment, market, "campaign");
      const t = studioCampaignCopy.en;
      const publishing: string[] = [];
      page.context().on("request", request => {
        const path = new URL(request.url()).pathname;
        if (request.method() !== "GET" && /\/(?:publish|publish-instagram|schedule)(?:\/|$)/.test(path)) publishing.push(path);
      });
      const count = (table: "action_runs" | "output_versions" | "deliveries" | "action_applications") =>
        sql(environment.db, `SELECT count(*) FROM ${table} WHERE workspace_id='${merchant.workspaceId}'`);
      const usage = () => sql(environment.db,
        `SELECT coalesce(sum(approved_deliveries),0) FROM workspace_usage WHERE workspace_id='${merchant.workspaceId}'`);
      await page.setViewportSize({ width: market === "hk" ? 1440 : 390, height: 900 });
      await signIn(page, environment, merchant);
      const { body, offerId } = await confirmLunch(page, merchant, market);
      try {
        await setLunchOutput(environment.llm, body);
        const { goal, prepare } = await fillLunchBrief(page, merchant, market);
        // Keep the overflow menu on the same line as the New conversation
        // control even with a long English label at phone width.
        const menu = await page.locator(".studio-more-toggle").boundingBox();
        const newChat = await page.locator(".studio-new-chat").boundingBox();
        expect(menu).toBeTruthy();
        expect(newChat).toBeTruthy();
        expect(Math.abs((menu!.y + menu!.height / 2) - (newChat!.y + newChat!.height / 2))).toBeLessThan(3);
        const runResponse = () => page.waitForResponse(r => r.request().method() === "POST" &&
          /\/api\/actions\/[^/]+\/run$/.test(new URL(r.url()).pathname), { timeout: 60_000 });
        const first = runResponse();
        await prepare.click();
        const initial = await (await first).json();
        expect(initial).toMatchObject({ state: "succeeded", versionNo: 1 });
        await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 30_000 });
        const chat = new URL(page.url()).searchParams.get("chat");
        expect(chat).toMatch(/^[0-9a-f-]{36}$/);
        expect(page.url()).not.toContain(encodeURIComponent(goal));
        expect(count("action_runs")).toBe("1");
        expect(count("output_versions")).toBe("1");
        await page.reload();
        await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 30_000 });
        expect(count("action_runs")).toBe("1");
        const finalText = "Join us! " + body;
        await setLunchOutput(environment.llm, finalText);
        await page.getByRole("button", { name: t.refine, exact: true }).click();
        await page.getByLabel(studioText("en").composer.label).fill("Use a warmer tone");
        const next = runResponse();
        await page.getByRole("button", { name: studioText("en").composer.send, exact: true }).click();
        const revised = await (await next).json();
        expect(revised).toMatchObject({ state: "succeeded", versionNo: 2 });
        expect(revised.versionId).not.toBe(initial.versionId);
        await expect(page.getByText(finalText, { exact: true })).toBeVisible({ timeout: 30_000 });
        const review = page.getByRole("link", { name: "Review version 2", exact: true });
        await expect(review).toHaveAttribute("href", new RegExp(revised.versionId));
        expect(new URL(page.url()).searchParams.get("chat")).toBe(chat);
        expect(count("action_runs")).toBe("2");
        expect(count("output_versions")).toBe("2");
        expect(sql(environment.db, `SELECT template_key, location_id, offer_id FROM actions
          WHERE workspace_id='${merchant.workspaceId}' AND offer_id IS NOT NULL`))
          .toBe(`offer-${channel}-post|${merchant.locationId}|${offerId}`);
        expect(usage()).toBe("0");
        if (process.env.STUDIO_LAYOUT_CHECK === "1") {
          await review.scrollIntoViewIfNeeded();
          await page.screenshot({ path: info.outputPath("draft.png") });
        }
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: environment.app });
        await review.click();
        const panel = page.getByRole("dialog");
        const approve = panel.getByRole("button", { name: "Approve version 2", exact: true });
        await expect(approve).toBeVisible({ timeout: 30_000 });
        await expect(panel).toContainText(finalText);
        await expect(panel).toContainText("Dine in only");
        expect(new URL(page.url()).searchParams.get("version")).toBe(revised.versionId);
        if (process.env.STUDIO_LAYOUT_CHECK === "1") {
          await page.screenshot({ path: info.outputPath("review.png") });
        }
        const ack = page.waitForResponse(r => r.url().endsWith(`/api/versions/${revised.versionId}/approve`));
        await approve.click();
        expect((await ack).status()).toBe(200);
        expect(usage()).toBe("0");
        expect(count("deliveries")).toBe("0");
        expect(count("action_applications")).toBe("0");
        const reminders = new Set<string>();
        const modes = market === "hk" ? ["copy", "copy", "export"] : ["export", "export", "copy"];
        for (const [index, mode] of modes.entries()) {
          const receipt = page.waitForResponse(r => r.url().endsWith(`/api/versions/${revised.versionId}/export`));
          const pending = page.waitForResponse(r => r.url().endsWith("/copy-follow-up") && r.request().method() === "POST");
          const file = mode === "export" ? page.waitForEvent("download") : null;
          const button = panel.getByRole("button", { name: mode === "copy" ? "Copy" : "Download text", exact: true });
          await expect(button).toBeEnabled({ timeout: 20_000 });
          await button.click();
          const exported = await receipt;
          expect(exported.status()).toBe(200);
          expect((await exported.json()).counted).toBe(index === 0);
          const followUp = await pending;
          expect(followUp.status()).toBe(200);
          expect(followUp.request().postDataJSON()).toMatchObject({ versionId: revised.versionId, mode, decision: "pending" });
          const { id } = await followUp.json();
          expect(id).toMatch(/^[1-9]\d*$/);
          reminders.add(id);
          if (file) expect(await readFile(await (await file).path(), "utf8")).toBe(finalText);
          else expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(finalText);
          expect(usage()).toBe("1");
        }
        expect(reminders.size).toBe(1);
        const deliveries = count("deliveries");
        await panel.getByRole("button", { name: "Close", exact: true }).click();
        await expect(panel).toHaveCount(0);
        expect(new URL(page.url()).searchParams.get("chat")).toBe(chat);
        expect(new URL(page.url()).searchParams.has("review")).toBe(false);
        const requestId = new URL((await review.getAttribute("href"))!, environment.app).searchParams.get("review");
        const turn = page.locator(`#studio-campaign-${requestId}`);
        await expect(turn).toBeFocused({ timeout: 15_000 });
        await checkOwnerReport(page, turn, environment.db, merchant, market, revised.versionId, [...reminders][0], info);
        expect(new URL(page.url()).searchParams.get("chat")).toBe(chat);
        expect(count("action_runs")).toBe("2");
        expect(count("output_versions")).toBe("2");
        expect(count("deliveries")).toBe(deliveries);
        expect(usage()).toBe("1");
        expect(publishing).toEqual([]);
      } finally {
        await setLunchOutput(environment.llm, null);
      }
    });
  }

  test("HK · Primary · owner recovers a lost run response and a blocked clipboard without claiming a post", async ({ page, environment }) => {
    const merchant = await seedMerchant(environment, "hk", "campaign");
    await signIn(page, environment, merchant);
    const { body } = await confirmLunch(page, merchant, "hk");
    const { prepare } = await fillLunchBrief(page, merchant, "hk");
    const attempts = async () => (await (await fetch(`${environment.llm}/requests`)).json()).length;
    const before = await attempts();
    const workspace = `workspace_id='${merchant.workspaceId}'`;
    const usage = () => sql(environment.db, `SELECT sum(approved_deliveries) FROM workspace_usage WHERE ${workspace}`);
    const reports = () => sql(environment.db, `SELECT count(*) FROM action_applications WHERE ${workspace}`);
    await setLunchOutput(environment.llm, body);
    try {
      // Let the local server commit normally, then drop only the browser response.
      let versionId = "";
      await page.route("**/api/actions/*/run", async route => {
        const completed = await route.fetch();
        expect(completed.status()).toBe(200);
        versionId = (await completed.json()).versionId;
        await route.abort("failed");
      }, { times: 1 });
      await prepare.click();
      await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 60_000 });
      expect(versionId).toMatch(/^[0-9a-f-]{36}$/);
      const review = page.getByRole("link", { name: "Review version 1", exact: true });
      await expect(review).toHaveAttribute("href", new RegExp(versionId));
      await review.click();
      const panel = page.getByRole("dialog");
      await panel.getByRole("button", { name: "Approve version 1", exact: true }).click();
      const copy = panel.getByRole("button", { name: "Copy", exact: true });
      await expect(copy).toBeEnabled();
      // Exercise refusal of both browser clipboard mechanisms on this page only.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { value: undefined });
        Object.defineProperty(document, "execCommand", { value: () => false });
      });
      await copy.click();
      await expect(panel).toContainText("Copy failed. Try again or download the text. One delivery counted.");
      expect(usage()).toBe("1");
      expect(reports()).toBe("0");
      expect(sql(environment.db, `SELECT count(*) FROM audit_events WHERE ${workspace}
        AND event='action.copy_follow_up_recorded'`)).toBe("0");

      const file = page.waitForEvent("download");
      const reminder = page.waitForResponse(r => r.url().endsWith("/copy-follow-up"));
      await panel.getByRole("button", { name: "Download text", exact: true }).click();
      expect(await readFile(await (await file).path(), "utf8")).toBe(body);
      expect((await reminder).status()).toBe(200);
      await panel.getByRole("button", { name: "Close", exact: true }).click();
      const posting = page.getByTestId("studio-campaign-posting");
      await expect(posting).toContainText("Primary · Google Business · Version 1");
      await posting.getByRole("button", { name: "Not yet", exact: true }).click();
      await expect(posting.getByText("Report posting", { exact: true })).toBeVisible();
      await expect(posting.getByRole("heading", { name: "Did you post this version?" })).toHaveCount(0);
      expect(reports()).toBe("0");
      expect(usage()).toBe("1");
      expect(sql(environment.db, `SELECT id FROM output_versions WHERE ${workspace}`)).toBe(versionId);
      expect(await attempts()).toBe(before + 1);
    } finally {
      await setLunchOutput(environment.llm, null);
    }
  });

  for (const [market, locale, width] of [["hk", "en", 1440], ["tw", "zh-HK", 390], ["hk", "zh-TW", 390]] as const) {
    test(`editable offer from Today · owner · Primary · ${market.toUpperCase()} · ${locale} · 390 and 1440 px`, async ({ page, environment }, info) => {
      const merchant = await seedMerchant(environment, market, "campaign");
      await page.setViewportSize({ width, height: 900 });
      await signIn(page, environment, merchant);
      await confirmLunch(page, merchant, market);
      const t = studioCampaignCopy[locale];
      const base = `/${locale}/owner/${merchant.slug}`;
      await page.goto(`${base}?location=primary`);
      const entry = page.getByRole("link", { name: t.starter, exact: true });
      await expect(entry).toBeVisible({ timeout: 20_000 });
      const mutations: string[] = [];
      page.on("request", req => {
        const path = new URL(req.url()).pathname;
        if (req.method() === "POST" && /^\/api\/(studio|actions|versions|offers)\//.test(path)) mutations.push(path);
      });
      await entry.click();
      const brief = page.getByRole("region", { name: t.title });
      await expect(brief).toBeVisible({ timeout: 35_000 });
      await waitForHydration(page);
      expect(new URL(page.url()).searchParams.get("location")).toBe("primary");
      expect(new URL(page.url()).searchParams.get("ask")).toBe("promote_offer");
      await expect(brief).toContainText(markets[market].amount);
      await expect(brief).toContainText("Dine in only");
      await brief.getByRole("radio", { name: t[markets[market].channel] }).check();
      const voice = brief.getByRole("combobox", { name: t.voice });
      if (await voice.count()) await voice.selectOption("warm");
      const prepare = brief.getByRole("button", { name: t.prepare });
      await expect(prepare).toBeDisabled();
      const goal = locale === "en" ? "Bring nearby office teams in for lunch" :
        locale === "zh-HK" ? "吸引附近嘅上班族嚟食晏" : "吸引附近上班族來吃午餐";
      await brief.getByLabel(t.goal).fill(goal);
      await expect(prepare).toBeEnabled();
      await expect(brief).toContainText(t.usage);
      await expect(brief).toContainText(t.review);
      for (const currentWidth of [width, width === 390 ? 1440 : 390]) {
        await page.setViewportSize({ width: currentWidth, height: 900 });
        await expect(brief.getByLabel(t.goal)).toHaveValue(goal);
        await expect(page.locator(".studio-new-chat")).toHaveAccessibleName(studioText(locale).header.newChat);
        const booking = brief.getByLabel(t.bookingInstruction);
        await booking.focus();
        await page.keyboard.press("Tab");
        await expect(prepare).toBeFocused();
        await expect(prepare).toBeInViewport();
        expect(await brief.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
        if (process.env.STUDIO_LAYOUT_CHECK === "1") {
          await page.screenshot({ path: info.outputPath(`campaign-${currentWidth}.png`) });
        }
        await page.keyboard.press("Shift+Tab");
        await expect(booking).toBeFocused();
      }
      expect(mutations).toEqual([]);
    });
  }
});
