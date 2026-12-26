import { test, expect, type Page } from "@playwright/test";
import { signInCopy } from "../../components/auth/sign-in-copy";
import {
  hostedAuthMailRequest,
  hostedAuthTarget,
  readSignInCode,
  type HostedAuthScenario,
} from "../../test/e2e/hosted-auth-target";
const target = hostedAuthTarget(process.env);
test.use({ trace: "off", screenshot: "off", video: "off" });
/** The isolated inbox adapter accepts {recipient,purpose:"sign-in",since} and returns a fresh six-digit code with recipient, purpose, receivedAt and expiresAt.
 * No hosted target or recipient has been selected in this migration. This suite is NOT RUN.
 */
async function deliveredCode(page: Page, scenario: HostedAuthScenario) {
  await page.goto("/en/owner/sign-in");
  const mail = hostedAuthMailRequest(target, scenario, new Date().toISOString());
  await page.locator("#sign-in-email").fill(mail.recipient);
  mail.inboxParams.since = new Date().toISOString();
  await page.getByRole("button", { name: signInCopy.en.emailAction, exact: true }).click();
  await expect(page.locator("#sign-in-code")).toBeVisible();
  let code: string | null = null;
  await expect(async () => {
    const response = await fetch(mail.inboxUrl, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
      headers: {
        "content-type": "application/json",
        ...(process.env.NEON_AUTH_TEST_INBOX_TOKEN ? { authorization: `Bearer ${process.env.NEON_AUTH_TEST_INBOX_TOKEN}` } : {}),
      },
      body: JSON.stringify(mail.inboxParams),
    });
    code = response.ok ? readSignInCode(mail, await response.json().catch(() => null)) : null;
    expect(code !== null).toBe(true);
  }).toPass({ timeout: 60000 });
  if (!code) throw new Error("isolated_sign_in_code_unavailable");
  return String(code);
}

async function submitCode(page: Page, code: string) {
  await page.locator("#sign-in-code").fill(code);
  await page.getByRole("button", { name: signInCopy.en.verifyCode, exact: true }).click();
}
test("managed mail delivery/redemption, logout, session invalidation and replay rejection", async ({
  page,
  browser,
}) => {
  const code = await deliveredCode(page, "redemption");
  await submitCode(page, code);
  await expect(page).toHaveURL(/\/en\/owner\/(?!sign-in)/);
  const retained = await page.context().storageState();
  const response = await page.request.post("/api/auth/sign-out");
  expect(response.ok()).toBe(true);
  const stale = await browser.newContext({ storageState: retained });
  try {
    const tab = await stale.newPage();
    await tab.goto(`${target.origin}/en/owner/select-workspace`);
    await expect(tab).toHaveURL(/owner\/sign-in/);
  } finally {
    await stale.close();
  }
  const replay = await page.request.post("/api/auth/sign-in/email-otp", {
    data: { email: target.redemptionRecipient, otp: code },
  });
  expect([400, 401, 403, 422]).toContain(replay.status());
  await page.goto("/en/owner/select-workspace");
  await expect(page).toHaveURL(/owner\/sign-in/);
});
test("managed expiry rejects a delivered code after the configured provider lifetime", async ({
  page,
}) => {
  test.setTimeout(target.codeTtlMs + 120000);
  const code = await deliveredCode(page, "expiry");
  await page.waitForTimeout(target.codeTtlMs + 1000);
  await submitCode(page, code);
  await expect(page.locator("#sign-in-code-error")).toHaveText(signInCopy.en.invalidCode);
  await page.goto("/en/owner/select-workspace");
  await expect(page).toHaveURL(/owner\/sign-in/);
});
test("safe callbacks reject off-origin magic-link and Google destinations", async ({
  request,
}) => {
  for (const path of ["magic-link", "social"]) {
    const result = await request.post(`/api/auth/sign-in/${path}`, {
      data: {
        email: target.redemptionRecipient,
        provider: "google",
        callbackURL: "https://outside.example.test/auth/callback",
      },
    });
    expect(result.status()).toBe(400);
  }
});
test("Google account selection and actual consent returns a managed session", async ({
  browser,
}) => {
  const context = await browser.newContext({
    storageState: target.googleState,
  });
  try {
    const page = await context.newPage();
    await page.goto(`${target.origin}/en/owner/sign-in`);
    await page.getByRole("button", { name: signInCopy.en.google, exact: true }).click();
    await expect(page).toHaveURL(/https:\/\/accounts\.google\.com\//);
    await page.getByText(target.googleEmail, { exact: true }).click();
    // Requires the dedicated authorized account to show a real consent screen.
    await expect(
      page.getByText(/wants access|wants to access|Sign in to/i).first(),
    ).toBeVisible();
    await page
      .getByRole("button", { name: /Continue|Allow/, exact: true })
      .click();
    await expect(page).toHaveURL(
      new RegExp(
        `^${target.origin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/en/owner/(?!sign-in)`,
      ),
    );
    const logout = await page.request.post(
      `${target.origin}/api/auth/sign-out`,
    );
    expect(logout.ok()).toBe(true);
  } finally {
    await context.close();
  }
});
