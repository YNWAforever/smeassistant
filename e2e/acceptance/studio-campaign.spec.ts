import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, restrictToLoopback, signIn, test, waitForHydration } from "../../test/e2e/fixtures";
import { seedMerchant, type MerchantSeed } from "../../test/e2e/seed";
import { studioCampaignCopy } from "../../lib/copy-studio-campaign";
import { studioText } from "../../lib/studio/copy";
import { sql, startEnvironment, type AcceptanceEnvironment } from "../../test/e2e/environment";

const markets = {
  hk: { price: 88, amount: "HK$88", currency: "HKD", timeZone: "Asia/Hong_Kong", channel: "google", label: "Google Business" },
  tw: { price: 180, amount: "NT$180", currency: "TWD", timeZone: "Asia/Taipei", channel: "instagram", label: "Instagram" },
} as const;

type Branch = "primary" | "other";
const booking = "Book at the counter";
const refinement = "Use a warmer tone";

async function confirmLunch(page: Page, merchant: MerchantSeed, market: keyof typeof markets, branch: Branch = "primary") {
  const { price, amount, currency, timeZone } = markets[market];
  const now = Date.now();
  const day = (offset: number) => new Date(now + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone });
  const data = {
    title: "Weekday lunch", details: "Rice bowl and tea for one", terms: "Dine in only", price_amount: price, currency,
    valid_from: day(0), valid_until: day(14), location_id: branch === "primary" ? merchant.locationId : merchant.otherLocationId,
    claims: [], prohibited_terms: [],
  };
  const response = await page.request.post(`/api/workspaces/${merchant.workspaceId}/offers`, { data });
  expect(response.status()).toBe(201);
  const { offer } = await response.json();
  const confirmed = await page.request.post(`/api/offers/${offer.id}/confirm`, { data: { expected_revision: offer.revision } });
  expect(confirmed.status()).toBe(200);
  const body = `Weekday lunch for ${amount}. Dine in only from ${day(0)} to ${day(14)}. Book at the counter.`;
  return { offerId: offer.id as string, revision: offer.revision as number, data, body };
}

async function modelRequests(llm: string): Promise<{ messages: { content: string }[] }[]> {
  const response = await fetch(`${llm}/requests`);
  expect(response.status).toBe(200);
  return response.json();
}

// Read what reached the fixture model, independent of the scripted response.
function campaignInput(request: { messages: { content: string }[] }) {
  const prompt = request.messages.map(message => message.content).join("\n");
  const evidence = prompt.split("-----BEGIN UNTRUSTED EVIDENCE-----")[1].split("-----END UNTRUSTED EVIDENCE-----")[0];
  return JSON.parse(evidence).campaign;
}

function watchPrivateText(page: Page, fields: string[]) {
  const leaks = new Set<string>();
  function inspect(value: string) {
    const url = new URL(value);
    // URLSearchParams decodes both '+' and '%20', including values on SPA navigations.
    const parts = [decodeURIComponent(url.pathname + url.hash), ...url.searchParams.values()];
    for (const text of fields) if (parts.some(part => part.includes(text))) leaks.add(text);
  }
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) inspect(frame.url()); });
  page.context().on("request", request => inspect(request.url()));
  return () => {
    inspect(page.url());
    expect([...leaks]).toEqual([]);
  };
}

async function setLunchOutput(llm: string, body: string | null) {
  const response = await fetch(`${llm}/output`, { method: "POST", body: JSON.stringify(body === null ? null : {
    title: "Lunch", body, facts_used: [], facts_needed: [], warnings: [], acceptance_criteria: [],
  }) });
  expect(response.ok).toBe(true);
}

async function fillLunchBrief(page: Page, merchant: MerchantSeed, market: keyof typeof markets, branch: Branch = "primary") {
  const t = studioCampaignCopy.en;
  const { amount, channel } = markets[market];
  await page.goto(`/en/owner/${merchant.slug}?location=${branch}`);
  await page.getByRole("link", { name: t.starter, exact: true }).click();
  const brief = page.getByRole("region", { name: t.title });
  await expect(brief).toBeVisible({ timeout: 35_000 });
  await waitForHydration(page);
  await expect(brief).toContainText(amount);
  await expect(brief).toContainText("Dine in only");
  const goal = "Fill quiet tables at lunch";
  await brief.getByLabel(t.goal).fill(goal);
  await brief.getByLabel(t.bookingInstruction).fill(booking);
  await brief.getByRole("radio", { name: t[channel] }).check();
  const voice = brief.getByRole("combobox", { name: t.voice });
  if (await voice.count()) await voice.selectOption("warm");
  const prepare = brief.getByRole("button", { name: t.prepare });
  await expect(prepare).toBeEnabled();
  return { goal, prepare, brief };
}

async function openHongKongBrief(page: Page, env: AcceptanceEnvironment, branch: Branch = "primary",
  beforeFill?: (merchant: MerchantSeed) => Promise<void>) {
  const merchant = await seedMerchant(env, "hk", "campaign");
  await signIn(page, env, merchant);
  const lunch = await confirmLunch(page, merchant, "hk", branch);
  if (beforeFill) await beforeFill(merchant);
  const fields = await fillLunchBrief(page, merchant, "hk", branch);
  return { merchant, lunch, ...fields };
}

const waitForRun = (page: Page) => page.waitForResponse(r => r.request().method() === "POST" &&
  /\/api\/actions\/[^/]+\/run$/.test(new URL(r.url()).pathname), { timeout: 60_000 });

async function warmRoutes(page: Page, paths: string[]): Promise<void> {
  if (!paths.length) return;
  const warm = await page.context().newPage();
  try {
    for (const path of paths) {
      await warm.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
      await waitForHydration(warm);
    }
  } finally {
    await warm.close();
  }
}

async function warmApiRoutes(page: Page, headers: Record<string, string>, paths: string[]): Promise<void> {
  for (const path of paths) {
    const response = await page.request.get(path, { headers, failOnStatusCode: false, timeout: 90_000 });
    if (response.status() >= 500) throw new Error(`Acceptance warmup failed: ${response.status()} ${path}`);
  }
}

async function firstDraft(page: Page, env: AcceptanceEnvironment, branch: Branch = "primary") {
  const { merchant, lunch, prepare } = await openHongKongBrief(page, env, branch);
  await setLunchOutput(env.llm, lunch.body);
  try {
    const run = waitForRun(page);
    await prepare.click();
    const response = await run;
    expect(response.status()).toBe(200);
    const draft = await response.json();
    expect(draft).toMatchObject({ state: "succeeded", versionNo: 1 });
    await expect(page.getByText(lunch.body, { exact: true })).toBeVisible({ timeout: 30_000 });
    const chat = new URL(page.url()).searchParams.get("chat");
    expect(chat).toMatch(/^[0-9a-f-]{36}$/);
    const review = page.getByRole("link", { name: "Review version 1", exact: true });
    await expect(review).toHaveAttribute("href", new RegExp(draft.versionId));
    return { merchant, lunch, review, versionId: draft.versionId as string, chat, runRequest: response.request() };
  } finally {
    await setLunchOutput(env.llm, null);
  }
}

async function changeOffer(tab: Page, lunch: Awaited<ReturnType<typeof confirmLunch>>) {
  const path = `/api/offers/${lunch.offerId}`;
  const edit = await tab.request.patch(path, {
    data: { ...lunch.data, expected_revision: lunch.revision, price_amount: 98 },
  });
  expect(edit.status()).toBe(200);
  const { offer } = await edit.json();
  expect(offer.revision).toBe(lunch.revision + 1);
  const confirmed = await tab.request.post(`${path}/confirm`, { data: { expected_revision: offer.revision } });
  expect(confirmed.status()).toBe(200);
}

async function holdDuringRun(page: Page, env: AcceptanceEnvironment, output: string,
  submit: Locator, change: () => Promise<void>) {
  const before = (await modelRequests(env.llm)).length;
  await setLunchOutput(env.llm, output);
  try {
    expect((await fetch(`${env.llm}/hold`, { method: "POST" })).ok).toBe(true);
    const run = waitForRun(page);
    try {
      await submit.click();
      // The fake model has received the request, so both server locks and UI setup are real.
      await expect.poll(async () => (await modelRequests(env.llm)).length, { timeout: 40_000 }).toBe(before + 1);
      await change();
    } finally {
      expect((await fetch(`${env.llm}/release`, { method: "POST" })).ok).toBe(true);
    }
    const response = await run;
    expect(response.status()).toBe(200);
    expect((await modelRequests(env.llm)).length).toBe(before + 1);
    return response.json();
  } finally {
    await setLunchOutput(env.llm, null);
  }
}

function expectNoDelivery(env: AcceptanceEnvironment, merchant: MerchantSeed) {
  const scope = `workspace_id='${merchant.workspaceId}'`;
  expect(sql(env.db, `SELECT (SELECT count(*) FROM deliveries WHERE ${scope}),
    (SELECT count(*) FROM action_applications WHERE ${scope}),
    (SELECT coalesce(sum(approved_deliveries),0) FROM workspace_usage WHERE ${scope})`)).toBe("0|0|0");
}

function expectNoDraft(env: AcceptanceEnvironment, merchant: MerchantSeed) {
  expectNoDelivery(env, merchant);
  const scope = `workspace_id='${merchant.workspaceId}'`;
  expect(sql(env.db, `SELECT (SELECT count(*) FROM action_runs WHERE ${scope}),
    (SELECT count(*) FROM output_versions WHERE ${scope})`)).toBe("0|0");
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
        const before = (await modelRequests(environment.llm)).length;
        const refinement = "Use a warmer tone in at most 120 characters";
        const expectPrivate = watchPrivateText(page, [goal, booking, refinement, body]);
        // Keep the overflow menu on the same line as the New conversation
        // control even with a long English label at phone width.
        const menu = await page.locator(".studio-more-toggle").boundingBox();
        const newChat = await page.locator(".studio-new-chat").boundingBox();
        expect(menu).toBeTruthy();
        expect(newChat).toBeTruthy();
        expect(Math.abs((menu!.y + menu!.height / 2) - (newChat!.y + newChat!.height / 2))).toBeLessThan(3);
        const first = waitForRun(page);
        await prepare.click();
        const initial = await (await first).json();
        expect(initial).toMatchObject({ state: "succeeded", versionNo: 1 });
        await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 30_000 });
        const chat = new URL(page.url()).searchParams.get("chat");
        expect(chat).toMatch(/^[0-9a-f-]{36}$/);
        expectPrivate();
        const generated = (await modelRequests(environment.llm)).slice(before);
        expect(generated).toHaveLength(1);
        expect(campaignInput(generated[0])).toMatchObject({ brief: { goal, bookingInstruction: booking } });
        expect(count("action_runs")).toBe("1");
        expect(count("output_versions")).toBe("1");
        await page.reload();
        await expect(page.getByText(body, { exact: true })).toBeVisible({ timeout: 30_000 });
        expect(count("action_runs")).toBe("1");
        const finalText = "Join us! " + body;
        await setLunchOutput(environment.llm, finalText);
        await page.getByRole("button", { name: t.refine, exact: true }).click();
        await page.getByLabel(studioText("en").composer.label).fill(refinement);
        const next = waitForRun(page);
        await page.getByRole("button", { name: studioText("en").composer.send, exact: true }).click();
        const revised = await (await next).json();
        expect(revised).toMatchObject({ state: "succeeded", versionNo: 2 });
        expect(revised.versionId).not.toBe(initial.versionId);
        const requests = (await modelRequests(environment.llm)).slice(before);
        expect(requests).toHaveLength(2);
        expect(campaignInput(requests[1])).toMatchObject({ brief: { goal, bookingInstruction: booking }, baseBody: body, refinement });
        await expect(page.getByText(finalText, { exact: true })).toBeVisible({ timeout: 30_000 });
        await expect(page.getByText(`${Array.from(finalText).length} / 120 characters`, { exact: false })).toBeVisible();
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
        const modes = ["copy", "export", "copy"];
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
        expectPrivate();
      } finally {
        await setLunchOutput(environment.llm, null);
      }
    });
  }

  for (const role of ["viewer", "editor"] as const) {
    const scenario = role === "viewer" ? "chat viewer can read the draft but cannot change or approve it"
      : "revoked chat editor loses the open review and cannot fall back to a different chat";
    test(`HK · Other · scoped manager · ${scenario}`, async ({ browser, page, environment }) => {
      const { merchant, lunch, chat, versionId } = await firstDraft(page, environment, "other");
      const { workspaceId } = merchant;
      const context = await browser.newContext({ baseURL: environment.app });
      try {
        await restrictToLoopback(context);
        const manager = await context.newPage();
        await signIn(manager, environment, merchant, "manager");
        const members = `/api/studio/conversations/${chat}/members`;
        const candidates = await page.request.get(`${members}?workspaceId=${workspaceId}`);
        expect(candidates.status()).toBe(200);
        const { userId } = (await candidates.json()).candidates.find((candidate: { email: string }) =>
          candidate.email === merchant.emails.manager);
        const share = await page.request.post(members, { data: { workspaceId, userId, role } });
        expect(share.status()).toBe(201);
        await manager.goto(page.url());
        await waitForHydration(manager);
        await expect(manager.getByText(lunch.body, { exact: true })).toBeVisible();
        const approve = `/api/versions/${versionId}/approve`;
        if (role === "viewer") {
          await expect(manager.getByText(studioText("en").notices.viewerShared)).toBeVisible();
          await expect(manager.getByLabel(studioText("en").composer.label)).toBeDisabled();
          await expect(manager.getByRole("link", { name: "Review version 1" })).toHaveCount(0);
          await expect(manager.getByRole("button", { name: /Refine in chat|Edit brief|I posted it/ })).toHaveCount(0);
          const refused = await manager.request.post(`/api/offers/${lunch.offerId}/promotions`, {
            headers: { "x-sme-expected-actor": userId },
            data: { channels: ["google"], conversationId: chat, expectedOfferRevision: lunch.revision },
          });
          expect(refused.status()).toBe(403);
          expect((await refused.json()).error).toBe("forbidden");
          const approval = await manager.request.post(approve, { headers: { "x-sme-expected-actor": userId }, data: {} });
          expect(approval.status()).toBe(404);
        } else {
          const other = await manager.request.post("/api/studio/conversations", {
            data: { workspaceId, locationId: merchant.otherLocationId, title: "Unrelated planning" },
          });
          expect(other.status()).toBe(201);
          const fallback = (await other.json()).conversation.id;
          await manager.getByRole("link", { name: "Review version 1", exact: true }).click();
          const panel = manager.getByRole("dialog");
          const confirm = panel.getByRole("button", { name: "Approve version 1", exact: true });
          await expect(confirm).toBeEnabled({ timeout: 30_000 });
          await expect(panel.locator("#draft-content")).toHaveValue(lunch.body);
          await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: environment.app });
          await manager.evaluate(() => navigator.clipboard.writeText("Revocation fixture sentinel"));
          const savedLink = manager.url();
          const revoke = await page.request.delete(`${members}?workspaceId=${workspaceId}&userId=${userId}`);
          expect(revoke.status()).toBe(200);
          const refusal = manager.waitForResponse(r => r.url().endsWith(approve) && r.request().method() === "POST");
          await confirm.click();
          expect((await refusal).status()).toBe(404);
          const denied = manager.getByRole("alert").filter({ hasText: studioText("en").errors.not_found });
          await expect(denied).toBeVisible();
          await expect(panel).toHaveCount(0);
          await expect(manager.getByText(lunch.body, { exact: true })).toHaveCount(0);
          await expect(manager.locator("#draft-content")).toHaveCount(0);
          expect(await manager.evaluate(() => navigator.clipboard.readText())).toBe("Revocation fixture sentinel");
          const read = await manager.request.get(`/api/studio/conversations/${chat}?workspaceId=${workspaceId}`);
          expect(read.status()).toBe(404);
          expect(await read.text()).not.toContain(lunch.body);
          await manager.goto(savedLink);
          await waitForHydration(manager);
          await expect(denied).toBeVisible();
          await expect(manager.getByLabel(studioText("en").composer.label)).toHaveCount(0);
          await expect(manager.getByText(lunch.body, { exact: true })).toHaveCount(0);
          expect(new URL(manager.url()).searchParams.get("chat")).not.toBe(fallback);
        }
        expect(sql(environment.db, `SELECT id, approval_state FROM output_versions WHERE workspace_id='${workspaceId}'`))
          .toBe(`${versionId}|draft`);
        expectNoDelivery(environment, merchant);
      } finally {
        await context.close();
      }
    });
  }

  for (const change of ["reconfirmed", "expired"] as const) {
    test(`HK · Primary · owner cannot submit an open brief after its offer is ${change}`, async ({ page, environment }) => {
      const { merchant, lunch, prepare } = await openHongKongBrief(page, environment);
      const attempts = (await modelRequests(environment.llm)).length;
      if (change === "reconfirmed") {
        // Change the disposable offer through the authenticated API while the
        // brief stays open. This isolates stale-submission refusal from tab
        // lifecycle behavior.
        await changeOffer(page, lunch);
      } else {
        // Move only the disposable offer's window into the past. Preserve the
        // confirmed revision to isolate expiry from the optimistic edit lock.
        expect(sql(environment.db, `UPDATE offers o SET
          valid_from=(now() AT TIME ZONE w.timezone)::date - 15,
          valid_until=(now() AT TIME ZONE w.timezone)::date - 1
          FROM workspaces w WHERE o.workspace_id=w.id AND w.id='${merchant.workspaceId}'
          AND o.id='${lunch.offerId}' RETURNING o.status,o.revision,public.offer_is_expired(o.valid_until,w.id)`))
          .toBe(`confirmed|${lunch.revision}|t`);
      }
      const submit = page.waitForResponse(r => r.url().endsWith(`/api/offers/${lunch.offerId}/promotions`));
      await prepare.click();
      const refused = await submit;
      expect(refused.status()).toBe(409);
      expect(refused.request().postDataJSON().expectedOfferRevision).toBe(lunch.revision);
      expect(await refused.json()).toMatchObject({ error: change === "expired" ? "offer_expired" : "offer_changed" });
      await expect(page.getByRole("link", { name: /Review version/ })).toHaveCount(0);
      await page.goto(`/en/owner/${merchant.slug}/conversation?new=1&ask=promote_offer&location=primary`);
      const brief = page.getByRole("region", { name: studioCampaignCopy.en.title });
      await expect(brief).toContainText(change === "expired" ? studioCampaignCopy.en.no_offers : "HK$98");
      await expect(brief).not.toContainText("HK$88");
      if (change === "expired") await expect(brief.getByRole("button", { name: "Prepare draft" })).toHaveCount(0);
      expect((await modelRequests(environment.llm)).length).toBe(attempts);
      expect(sql(environment.db, `SELECT count(*) FROM actions WHERE workspace_id='${merchant.workspaceId}' AND offer_id IS NOT NULL`)).toBe("0");
      expectNoDraft(environment, merchant);
    });
  }

  test("HK · Primary · owner reconfirms the offer in a second tab during generation", async ({ page, environment }) => {
    let second: Page | null = null;
    const { merchant, lunch, prepare } = await openHongKongBrief(page, environment, "primary", async merchant => {
      second = await page.context().newPage();
      await second.goto(`/en/owner/${merchant.slug}/actions/new?mode=offer&location=primary`);
      await expect(second.getByText("Weekday lunch", { exact: true })).toBeVisible();
      await page.bringToFront();
    });
    if (!second) throw new Error("Expected the second offer tab");
    const secondTab: Page = second;
    try {
      await expect(prepare).toBeEnabled();
      const result = await holdDuringRun(page, environment, lunch.body, prepare, () => changeOffer(secondTab, lunch));
      expect(result).toMatchObject({ state: "failed", error: "offer_changed" });
      await expect(page.getByText(studioCampaignCopy.en.changedWork)).toBeVisible();
      await page.reload();
      await expect(page.getByText(studioCampaignCopy.en.changedWork)).toBeVisible();
      await expect(page.getByText(lunch.body, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: /Review version/ })).toHaveCount(0);
      expect(sql(environment.db, `SELECT count(*) FROM output_versions WHERE workspace_id='${merchant.workspaceId}'`)).toBe("0");
      expect(sql(environment.db, `SELECT state,error,input_tokens>0,output_tokens>0 FROM action_runs
        WHERE workspace_id='${merchant.workspaceId}'`)).toBe("failed|offer_changed|t|t");
      expectNoDelivery(environment, merchant);
    } finally {
      await secondTab.close();
    }
  });

  test("HK · Primary · owner's competing edit in another tab wins over an in-flight refinement", async ({ page, environment }) => {
    const { merchant, lunch, review, versionId } = await firstDraft(page, environment);
    const second = await page.context().newPage();
    try {
      await second.goto(new URL((await review.getAttribute("href"))!, environment.app).href);
      await waitForHydration(second);
      const panel = second.getByRole("dialog");
      await panel.getByRole("button", { name: "Edit text", exact: true }).click();
      const manual = `Today's special! ${lunch.body}`;
      await panel.locator("#draft-content").fill(manual);
      await page.getByRole("button", { name: "Refine in chat" }).click();
      await page.getByLabel(studioText("en").composer.label).fill(refinement);
      const stale = `Join us! ${lunch.body}`;
      const send = page.getByRole("button", { name: studioText("en").composer.send, exact: true });
      const result = await holdDuringRun(page, environment, stale, send, async () => {
        const saved = second.waitForResponse(r => r.url().endsWith("/versions") && r.request().method() === "POST");
        await panel.getByRole("button", { name: "Save my edits", exact: true }).click();
        const response = await saved;
        expect(response.status()).toBe(201);
        expect(response.request().postDataJSON()).toMatchObject({ base_version_id: versionId, body: manual });
        expect(await response.json()).toMatchObject({ versionNo: 2 });
      });
      expect(result).toMatchObject({ state: "failed", error: "version_conflict" });
      await expect(page.getByText(studioCampaignCopy.en.changedWork)).toBeVisible();
      await page.reload();
      await expect(page.getByText(manual, { exact: true })).toBeVisible();
      await expect(page.getByText(stale, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Review version 2", exact: true })).toBeVisible();
      expect(sql(environment.db, `SELECT version_no,author_type,approval_state FROM output_versions
        WHERE workspace_id='${merchant.workspaceId}' ORDER BY version_no`)).toBe("1|agent|superseded\n2|user|draft");
      expect(sql(environment.db, `SELECT error,input_tokens>0,output_tokens>0 FROM action_runs
        WHERE workspace_id='${merchant.workspaceId}' AND state='failed'`)).toBe("version_conflict|t|t");
      expectNoDelivery(environment, merchant);
    } finally {
      await second.close();
    }
  });

  test("HK · Primary · owner can keep editing when generation pauses (simulated 503)", async ({ page, environment }) => {
    const { merchant, goal, brief, prepare } = await openHongKongBrief(page, environment);
    const t = studioCampaignCopy.en;
    const before = (await modelRequests(environment.llm)).length;
    let calls = 0;
    await page.route("**/api/actions/*/run", route => {
      calls++;
      return route.fulfill({ status: 503, json: { error: "ai_paused" } });
    });
    await prepare.click();
    await expect(brief).toContainText(t.paused);
    await expect(prepare).toBeDisabled();
    await expect(brief.getByLabel(t.goal)).toHaveValue(goal);
    await expect(brief.getByLabel(t.bookingInstruction)).toHaveValue(booking);
    await brief.getByLabel(t.goal).fill("Fill the last lunch tables");
    await expect(brief.getByLabel(t.goal)).toHaveValue("Fill the last lunch tables");
    await expect(brief.getByRole("link", { name: t.tasks })).toHaveAttribute("href",
      `/en/owner/${merchant.slug}/actions?location=primary`);
    await expect(prepare).toBeDisabled();
    expect(calls).toBe(1);
    expect((await modelRequests(environment.llm)).length).toBe(before);
    expectNoDraft(environment, merchant);
  });

  test("HK · Primary · owner keeps a delivered task when the pilot closes mid-flow (simulated 404)", async ({ page, environment }) => {
    const { merchant, lunch, review, versionId } = await firstDraft(page, environment);
    await review.click();
    const panel = page.getByRole("dialog");
    const task = await panel.getByRole("link", { name: "Open task", exact: true }).getAttribute("href");
    expect(task).toContain(`version=${versionId}`);
    await panel.getByRole("button", { name: "Approve version 1" }).click();
    const download = page.waitForEvent("download");
    const pending = page.waitForResponse(r => r.url().endsWith("/copy-follow-up"));
    await panel.getByRole("button", { name: "Download text" }).click();
    expect(await readFile(await (await download).path(), "utf8")).toBe(lunch.body);
    expect((await pending).status()).toBe(200);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByTestId("studio-campaign-posting")).toBeVisible();

    const { prepare } = await fillLunchBrief(page, merchant, "hk");
    const before = (await modelRequests(environment.llm)).length;
    let calls = 0;
    // Only the scoped pilot command is intercepted. Chat and Tasks keep their real authorization.
    await page.route(`**/api/offers/${lunch.offerId}/promotions`, route => {
      calls++;
      return route.fulfill({ status: 404, json: { error: "not_found" } });
    });
    await prepare.click();
    await expect(page.getByText(studioCampaignCopy.en.missing, { exact: true })).toBeVisible();
    await expect(prepare).toHaveCount(0);
    await expect(page.getByLabel(studioText("en").composer.label)).toBeEnabled();
    await page.goto(task!);
    await expect(page.locator("#draft-content")).toHaveValue(lunch.body);
    await expect(page.locator(".approval-panel").getByRole("button", { name: "Copy text", exact: true })).toBeEnabled();
    expect(calls).toBe(1);
    expect((await modelRequests(environment.llm)).length).toBe(before);
    const scope = `workspace_id='${merchant.workspaceId}'`;
    expect(sql(environment.db, `SELECT id,approval_state FROM output_versions WHERE ${scope}`)).toBe(`${versionId}|approved`);
    expect(sql(environment.db, `SELECT version_id,mode,counted FROM deliveries WHERE ${scope}`)).toBe(`${versionId}|export|t`);
    expect(sql(environment.db, `SELECT sum(approved_deliveries) FROM workspace_usage WHERE ${scope}`)).toBe("1");
    expect(sql(environment.db, `SELECT count(*) FROM action_applications WHERE ${scope}`)).toBe("0");
  });

  test("HK · Primary · owner explicitly retries the same request after it never reached the queue", async ({ page, environment }) => {
    const { merchant, lunch, prepare } = await openHongKongBrief(page, environment);
    const before = (await modelRequests(environment.llm)).length;
    const attempts: { action: string; body: unknown }[] = [];
    await page.route("**/api/actions/*/run", route => {
      attempts.push({ action: route.request().url(), body: route.request().postDataJSON() });
      return attempts.length === 1 ? route.abort("failed") : route.continue();
    });
    await setLunchOutput(environment.llm, lunch.body);
    try {
      await prepare.click();
      const check = page.getByRole("button", { name: studioCampaignCopy.en.check, exact: true });
      await expect(check).toBeEnabled({ timeout: 40_000 });
      const checked = page.waitForResponse(r => r.url().includes("/campaigns?") && r.request().method() === "GET");
      await check.click();
      expect((await checked).status()).toBe(200);
      const retry = page.getByRole("button", { name: studioCampaignCopy.en.retry, exact: true });
      await expect(retry).toBeEnabled();
      expect(attempts).toHaveLength(1);
      expectNoDraft(environment, merchant);
      expect((await modelRequests(environment.llm)).length).toBe(before);
      await retry.click();
      await expect(page.getByText(lunch.body, { exact: true })).toBeVisible({ timeout: 45_000 });
      expect(attempts).toHaveLength(2);
      expect(attempts[1]).toEqual(attempts[0]);
      expect((await modelRequests(environment.llm)).length).toBe(before + 1);
      expect(sql(environment.db, `SELECT count(*) FROM output_versions WHERE workspace_id='${merchant.workspaceId}'`)).toBe("1");
      await expect(page.getByLabel(studioText("en").composer.label)).toBeEnabled();
    } finally {
      await setLunchOutput(environment.llm, null);
    }
  });

  test("HK · Primary · first Copy starts during the gesture and waits for the authorized text", async ({ page, environment }) => {
    const { merchant, lunch, review, versionId } = await firstDraft(page, environment);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: environment.app });
    await review.click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Approve version 1", exact: true }).click();
    const copy = panel.getByRole("button", { name: "Copy", exact: true });
    await expect(copy).toBeEnabled();
    await page.evaluate(async () => {
      await navigator.clipboard.writeText("previous value");
      // Model a browser that only accepts writes inside the original gesture.
      const clipboard = navigator.clipboard;
      const write = clipboard.write.bind(clipboard);
      let clicking = false;
      document.addEventListener("click", () => { clicking = true; }, true);
      window.addEventListener("click", () => { clicking = false; });
      clipboard.write = items => clicking ? write(items) : Promise.reject(new Error("loss of gesture"));
      clipboard.writeText = async () => { throw new Error("plain writes unavailable"); };
      document.execCommand = () => true; // No actual copy event.
    });
    const path = `/api/versions/${versionId}/export`;
    let requests = 0;
    await page.route("**" + path, async route => {
      requests++;
      // Complete the real export after the click handler has returned.
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      await route.fulfill({ response });
    });
    const reminder = page.waitForResponse(r => r.url().endsWith("/copy-follow-up"));
    await copy.click();
    await expect(panel).toContainText("Text copied. One delivery counted.");
    expect((await reminder).status()).toBe(200);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(lunch.body);
    expect(requests).toBe(1);
    expect(sql(environment.db, `SELECT count(*) FROM deliveries WHERE workspace_id='${merchant.workspaceId}'`)).toBe("1");
  });

  test("HK · Primary · an empty legacy copy cannot report success", async ({ page, environment }) => {
    const { merchant, review } = await firstDraft(page, environment);
    await review.click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Approve version 1", exact: true }).click();
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", { value: undefined });
      document.execCommand = () => true;
    });
    await panel.getByRole("button", { name: "Copy", exact: true }).click();
    await expect(panel).toContainText("Export counted. Copy again at no extra cost.");
    expect(sql(environment.db, `SELECT count(*) FROM audit_events WHERE workspace_id='${merchant.workspaceId}'
      AND event='action.copy_follow_up_recorded'`)).toBe("0");
    await expect(panel.locator("textarea[readonly][tabindex='-1']")).toHaveCount(0);
  });

  test("HK · Primary · owner can recover a truncated export receipt, but cannot recopy after the offer changes", async ({ page, environment }) => {
    const { merchant, lunch, review, versionId } = await firstDraft(page, environment);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: environment.app });
    await review.click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Approve version 1", exact: true }).click();
    const copy = panel.getByRole("button", { name: /^(Copy|Copy again)$/ });
    await expect(copy).toBeEnabled();
    const path = `/api/versions/${versionId}/export`;
    const keys: string[] = [];
    const usage = () => sql(environment.db, `SELECT sum(approved_deliveries) FROM workspace_usage WHERE workspace_id='${merchant.workspaceId}'`);
    const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
    const reset = () => page.evaluate(() => navigator.clipboard.writeText("unchanged"));
    await reset();
    await page.route("**" + path, async route => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().postDataJSON().idempotency_key);
      // Reconfirm after the browser sends the repeat request. A preceding
      // refresh could otherwise see the new offer and remove Copy first.
      if (keys.length === 2) await changeOffer(page, lunch);
      if (keys.length > 1) return route.continue();
      const receipt = await route.fetch();
      expect(receipt.status()).toBe(200);
      await route.fulfill({ status: 200, contentType: "application/json", body: '{"counted":' });
    });
    const first = page.waitForResponse(r => r.url().endsWith(path));
    await copy.click();
    await first;
    await expect(copy).toBeEnabled();
    expect(await clipboard()).toBe("unchanged");
    expect(usage()).toBe("1");
    expect(keys).toHaveLength(1);
    const reminder = page.waitForResponse(r => r.url().endsWith("/copy-follow-up"));
    await copy.click();
    expect((await reminder).status()).toBe(200);
    expect(keys[0]).toBeTruthy();
    expect(keys).toHaveLength(1);
    expect(await clipboard()).toBe(lunch.body);
    await reset();
    const blocked = page.waitForResponse(r => r.url().endsWith(path), { timeout: 30_000 });
    await copy.click();
    expect((await blocked).status()).toBe(409);
    expect(keys).toEqual([keys[0], keys[0]]);
    expect(await clipboard()).toBe("unchanged");
    expect(usage()).toBe("1");
    expect(sql(environment.db, `SELECT count(*) FROM deliveries WHERE version_id='${versionId}'`)).toBe("1");
  });

  test("HK · Other · a manager signing in on another tab cannot inherit the owner's unsent brief", async ({ page, environment }) => {
    const { merchant, goal, brief } = await openHongKongBrief(page, environment, "other");
    const before = (await modelRequests(environment.llm)).length;
    await expect(brief.getByLabel(studioCampaignCopy.en.goal)).toHaveValue(goal);
    const owner = sql(environment.db, `SELECT user_id FROM workspace_members WHERE workspace_id='${merchant.workspaceId}' AND role='owner'`);
    expect(owner).toMatch(/^[0-9a-f-]{36}$/);
    const tab = await page.context().newPage();
    expect((await tab.request.post("/api/auth/sign-out")).status()).toBe(200);
    await signIn(tab, environment, merchant, "manager");
    // Both members may work at Other. A submission from the old screen must still fail.
    const stale = await page.request.post("/api/studio/conversations", {
      headers: { "x-sme-expected-actor": owner },
      data: { workspaceId: merchant.workspaceId, locationId: merchant.otherLocationId },
    });
    expect(stale.status()).toBe(403);
    expect(sql(environment.db, `SELECT count(*) FROM studio_conversations WHERE workspace_id='${merchant.workspaceId}'`)).toBe("0");
    await page.bringToFront();
    // Headless Chromium can keep both tabs visible. Exercise the tab-return check explicitly.
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(page.getByText(studioText("en").errors.not_found, { exact: true })).toBeVisible();
    await expect.poll(() => page.locator("textarea, input").evaluateAll(nodes =>
      nodes.map(n => (n as HTMLInputElement | HTMLTextAreaElement).value))).not.toContain(goal);
    await expect(page.getByText(goal, { exact: true })).toHaveCount(0);
    expect((await modelRequests(environment.llm)).length).toBe(before);
    expectNoDraft(environment, merchant);
    await page.getByRole("link", { name: studioText("en").header.back, exact: true }).click();
    await expect(page.locator(".workspace-shell")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(studioText("en").errors.not_found, { exact: true })).toHaveCount(0);
    await tab.close();
  });

  test("HK · Primary · owner recovers a lost run response and a blocked clipboard without claiming a post", async ({ page, environment }) => {
    const merchant = await seedMerchant(environment, "hk", "campaign");
    await signIn(page, environment, merchant);
    const { body } = await confirmLunch(page, merchant, "hk");
    const { prepare } = await fillLunchBrief(page, merchant, "hk");
    const attempts = async () => (await modelRequests(environment.llm)).length;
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
      await expect(panel).toContainText("Export counted. Copy again at no extra cost.");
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

  test("HK · Primary · empty revision keeps the draft and retries once only on request", async ({ page, environment }) => {
    const { merchant, lunch } = await firstDraft(page, environment);
    const before = (await modelRequests(environment.llm)).length;
    const updated = "今日晏晝食咩好？😋 " + lunch.body + " 🍽️";
    const scripted = ["", { title: "Lunch", body: updated, facts_used: [], facts_needed: [], warnings: [], acceptance_criteria: [] }];
    try {
      expect((await fetch(`${environment.llm}/outputs`, { method: "POST", body: JSON.stringify(scripted) })).ok).toBe(true);
      await page.getByRole("button", { name: "Refine in chat" }).click();
      await page.getByLabel(studioText("en").composer.label).fill("Add two emoji");
      const request = waitForRun(page);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      expect(await (await request).json()).toMatchObject({ state: "failed" });
      await expect(page.getByText(studioCampaignCopy.en.no_model_output)).toBeVisible();
      await page.reload();
      await expect(page.getByText(studioCampaignCopy.en.no_model_output)).toBeVisible();
      await expect(page.getByText(lunch.body, { exact: true })).toBeVisible();
      expect((await modelRequests(environment.llm)).length).toBe(before + 1);
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(page.getByText(studioCampaignCopy.en.previousEmpty)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
      await page.getByRole("link", { name: "Review version 2" }).click();
      const review = page.getByRole("dialog");
      await expect(review.locator("#draft-content")).toHaveValue(updated, { timeout: 45_000 });
      await expect(review.getByText(`${Array.from(updated).length} characters`, { exact: true })).toBeVisible();
      expect((await modelRequests(environment.llm)).length).toBe(before + 2);
      expectNoDelivery(environment, merchant);
    } finally {
      await setLunchOutput(environment.llm, null);
    }
  });

  test("TW · Primary · zh-TW · explain rejected dates, recover in the brief and show NT$ in review", async ({ page, environment }) => {
    const merchant = await seedMerchant(environment, "tw", "campaign");
    await signIn(page, environment, merchant);
    const { data } = await confirmLunch(page, merchant, "tw");
    const t = studioCampaignCopy["zh-TW"];
    await page.goto(`/zh-TW/owner/${merchant.slug}/conversation?location=primary&new=1&ask=promote_offer`);
    const brief = page.getByRole("region", { name: t.title });
    await expect(brief).toContainText("NT$180", { timeout: 35_000 });
    await waitForHydration(page);
    await brief.getByRole("radio", { name: t.instagram }).check();
    const voice = brief.getByRole("combobox", { name: t.voice });
    if (await voice.count()) await voice.selectOption("warm");
    await brief.getByLabel(t.goal).fill("邀請附近的上班族來吃午餐");
    const prepare = brief.getByRole("button", { name: t.prepare });
    try {
      await setLunchOutput(environment.llm, "平日單人午餐 NT$180，限內用。");
      const failed = waitForRun(page);
      await prepare.click();
      expect(await (await failed).json()).toMatchObject({ state: "failed", error: "offer_conflict" });
      await expect(page.getByText(t.offer_dates_missing)).toBeVisible();
      await page.reload();
      await expect(page.getByText(t.offer_dates_missing)).toBeVisible();
      await page.getByRole("button", { name: t.editBrief, exact: true }).click();
      await expect(brief.getByLabel(t.goal)).toHaveValue("邀請附近的上班族來吃午餐");
      const body = `平日單人午餐 NT$180。優惠期間 ${data.valid_from} 至 ${data.valid_until}，限內用，請至櫃檯訂位。`;
      await setLunchOutput(environment.llm, body);
      await brief.getByLabel(t.goal).fill("請保留完整起訖日期，邀請附近的上班族來吃午餐");
      await prepare.click();
      await page.getByRole("link", { name: "審核版本 1", exact: true }).click({ timeout: 35_000 });
      const panel = page.getByRole("dialog");
      await expect(panel.getByText("NT$180", { exact: true })).toBeVisible({ timeout: 45_000 });
      await expect(panel.getByRole("textbox", { name: "草稿" })).toHaveValue(body);
      expectNoDelivery(environment, merchant);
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
        const composer = page.getByLabel(studioText(locale).composer.label, { exact: true });
        if (currentWidth === 390) {
          await expect(composer).toBeHidden();
          await expect(brief.getByRole("button", { name: t.cancel, exact: true })).toBeVisible();
        } else {
          await expect(composer).toBeVisible();
        }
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

  test("HK · Primary · accounting-pending notice keeps the saved brief and offers no retry", async ({ page, environment }) => {
    const { merchant, lunch, goal, prepare, brief } = await openHongKongBrief(page, environment);
    const t = studioCampaignCopy.en;
    const before = (await modelRequests(environment.llm)).length;
    let calls = 0;
    await page.route(`**/api/offers/${lunch.offerId}/promotions`, route => {
      calls += 1;
      return route.fulfill({ status: 503, json: { error: "ai_accounting_pending" } });
    });
    await prepare.click();
    await expect(brief).toContainText(t.accountingPending);
    await expect(brief.getByRole("button", { name: t.prepare })).toBeDisabled();
    await expect(brief.getByLabel(t.goal)).toHaveValue(goal);
    await expect(brief.getByLabel(t.bookingInstruction)).toHaveValue(booking);
    await expect(page.getByRole("button", { name: t.retry, exact: true })).toHaveCount(0);
    expect(calls).toBe(1);
    expect((await modelRequests(environment.llm)).length).toBe(before);
    expectNoDraft(environment, merchant);
  });
});

const rollbackTest = test.extend<object, { environment: AcceptanceEnvironment }>({
  // A dedicated worker fixture keeps the disabled process away from other journeys.
  environment: [async ({}, runFixture) => {
    const environment = await startEnvironment();
    try {
      await runFixture(environment);
    } finally {
      await environment.stop();
    }
  }, { scope: "worker", timeout: 240_000 }],
});

rollbackTest.describe("Owner Studio campaign rollback", () => {
  rollbackTest.skip(process.env.CONVERSATION_STUDIO_ENABLED !== "true", "Requires enabled Studio on an isolated local fixture");

  rollbackTest("flag-off rollback preserves campaign history and Tasks", async ({ page, environment }) => {
    rollbackTest.setTimeout(300_000);
    const { merchant, lunch, review, versionId, chat, runRequest } = await firstDraft(page, environment);
    const base = `/en/owner/${merchant.slug}`;
    const scope = `workspace_id='${merchant.workspaceId}'`;
    const history = () => {
      const tables = ["actions", "action_runs", "output_versions", "deliveries",
        "workspace_usage", "action_applications", "audit_events", "studio_conversations", "studio_messages"] as const;
      const queries = tables.map(table => {
        return `SELECT '${table}', coalesce(jsonb_agg(to_jsonb(saved) ORDER BY to_jsonb(saved)), '[]')
          FROM ${table} saved WHERE ${scope}`;
      });
      return sql(environment.db, queries.join("\nUNION ALL\n") + "\nORDER BY 1");
    };
    const taskPath = new URL(runRequest.url()).pathname.replace(/^\/api(.*)\/run$/, "$1");
    const actor = runRequest.headers()["x-sme-expected-actor"];
    expect(actor).toMatch(/^[0-9a-f-]{36}$/);

    await review.click();
    const panel = page.getByRole("dialog");
    await panel.getByRole("button", { name: "Approve version 1" }).click();
    const firstFile = page.waitForEvent("download");
    const firstExport = page.waitForResponse(r =>
      r.url().endsWith(`/api/versions/${versionId}/export`) && r.request().method() === "POST");
    const followUp = page.waitForResponse(r => r.url().endsWith("/copy-follow-up") && r.request().method() === "POST");
    await panel.getByRole("button", { name: "Download text", exact: true }).click();
    expect(await readFile(await (await firstFile).path(), "utf8")).toBe(lunch.body);
    const initialReceipt = await firstExport;
    expect(initialReceipt.status()).toBe(200);
    const originalReceipt = await initialReceipt.json();
    expect(originalReceipt).toMatchObject({ counted: true, usage: { approved_deliveries: 1 } });
    const reminder = await followUp;
    expect(reminder.status()).toBe(200);
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    const posting = page.getByTestId("studio-campaign-posting");
    const report = page.waitForResponse(r => r.url().endsWith("/applied") && r.request().method() === "POST");
    await posting.getByRole("button", { name: "I posted it", exact: true }).click();
    expect((await report).status()).toBe(201);
    await expect(posting.getByText("Posted · reported by you", { exact: true })).toBeVisible();

    const baseline = history();
    const providerRequests = (await modelRequests(environment.llm)).length;
    expect(providerRequests).toBe(1);
    // Disconnect Next's development reload socket before switching servers. Retain
    // the same authenticated browser context and commands across the restart.
    await page.goto("about:blank");
    await environment.restartWithCampaignDisabled();
    const headers = { "x-sme-expected-actor": actor };
    const taskUrl = `${base}${taskPath}?location=primary`;
    await warmRoutes(page, [
      `${base}?location=primary`,
      `${base}/actions?location=primary`,
      `${base}/conversation?new=1&ask=promote_offer&location=primary`,
      taskUrl,
    ]);
    await warmApiRoutes(page, headers, [
      `/api/workspaces/${merchant.workspaceId}/offers`,
      `/api/offers/${lunch.offerId}/promotions`,
      new URL(runRequest.url()).pathname,
      new URL(reminder.url()).pathname,
    ]);

    // Use the same browser session with fresh commands from the enabled flow.
    // The first request targets an unused channel and the second has a new request ID.
    const promotion = await page.request.post(`/api/offers/${lunch.offerId}/promotions`, {
      headers, data: { channels: ["instagram"], conversationId: chat, expectedOfferRevision: lunch.revision },
    });
    expect(promotion.status()).toBe(404);
    expect(await promotion.json()).toEqual({ error: "not_found" });
    const previousRun = runRequest.postDataJSON();
    const run = await page.request.post(runRequest.url(), {
      headers, data: { campaign: { ...previousRun.campaign, requestId: randomUUID() } },
    });
    expect(run.status()).toBe(404);
    expect(await run.json()).toEqual({ error: "not_found" });
    const disabledReminder = await page.request.post(reminder.url(), { headers, data: reminder.request().postDataJSON() });
    expect(disabledReminder.status()).toBe(409);
    expect(await disabledReminder.json()).toEqual({ error: "version_not_applicable" });
    expect((await page.request.get(`/api/workspaces/${merchant.workspaceId}/offers`)).status()).toBe(200);
    expect((await page.request.get(`/api/studio/conversations/${chat}?workspaceId=${merchant.workspaceId}`)).status()).toBe(200);
    expect(history()).toBe(baseline);

    await page.goto(`${base}?location=primary`);
    await expect(page.locator(".workspace-shell")).toBeVisible();
    await expect(page.getByRole("link", { name: studioCampaignCopy.en.starter, exact: true })).toHaveCount(0);
    await page.goto(`${base}/conversation?new=1&ask=promote_offer&location=primary`);
    await expect(page.getByLabel(studioText("en").composer.label, { exact: true })).toBeEnabled();
    await expect(page.getByRole("region", { name: studioCampaignCopy.en.title })).toHaveCount(0);

    await page.goto(`${base}/actions?location=primary`);
    // Reporting the post moved this fixture task from the open queue to Completed.
    await page.locator("a.queue-done-link").click({ timeout: 15_000 });
    const task = page.locator(`a[href="${base}${taskPath}?location=primary"]`);
    await expect(task).toBeVisible();
    await task.click();
    await expect(page.locator("#draft-content")).toHaveValue(lunch.body, { timeout: 60_000 });
    const taskPanel = page.locator(".approval-panel");
    await expect(taskPanel.getByRole("status")).toContainText("Export recorded. One delivery counted.", { timeout: 30_000 });
    const download = taskPanel.getByRole("button", { name: /^(Start download again|Download again|Download text file)/ });
    await expect(download).toBeEnabled();
    await page.locator(".owner-workflow-disclosure > summary").click();
    let repeatPosts = 0;
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname === `/api/versions/${versionId}/export`) repeatPosts += 1;
    });
    const repeatFile = page.waitForEvent("download", { timeout: 30_000 });
    await download.click();
    expect(await readFile(await (await repeatFile).path(), "utf8")).toBe(lunch.body);
    await expect(download).toBeEnabled();
    // The read-only receipt restores local download without another export
    // request; the original counted receipt remains immutable.
    expect(repeatPosts).toBe(0);
    expect(sql(environment.db, `SELECT version_id, mode, counted FROM deliveries WHERE ${scope}`))
      .toBe(`${versionId}|export|t`);
    expect(history()).toBe(baseline);
    expect((await modelRequests(environment.llm)).length).toBe(providerRequests);
  });
});
