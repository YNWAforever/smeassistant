import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const signInWithOtp = vi.fn(async () => ({ error: null }));
const sendCode = vi.fn(async () => ({ error: null }));
const from = vi.fn();
const signInRecipient = vi.fn();
const rateLimit = vi.fn();

vi.mock("@/lib/identity/neon", () => ({
  getNeonAuth: () => ({ signIn: { magicLink: signInWithOtp }, emailOtp: { sendVerificationOtp: sendCode } }),
}));
vi.mock("@/lib/repositories/membership", () => ({ membershipRepository: { hasPendingInvitation: (email:string) => from(email), hasSignInMembership: (email:string) => signInRecipient(email) } }));
vi.mock("@/lib/security/rate-limit", () => ({
  enforceCompositeIdentifierRateLimit: () => rateLimit(),
  rateLimitUnavailableResponse: () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 }),
  rateLimitedResponse: () => new Response(JSON.stringify({ error: "rate_limited" }), { status: 429 }),
}));

const original = process.env.NEXT_PUBLIC_SITE_URL;

function post(body: unknown) {
  return import("./route").then(({ POST }) =>
    POST(new Request("https://app.test/api/workspace-invites/magic-link", { method: "POST", body: JSON.stringify(body) })),
  );
}

function pendingRow(exists: boolean) { return Promise.resolve(exists); }

beforeEach(() => {
  process.env.NEXT_PUBLIC_SITE_URL = "https://app.example.com";
  rateLimit.mockResolvedValue({ allowed: true, unavailable: false });
  signInRecipient.mockImplementation((email: string) => from(email));
});

afterEach(() => {
  vi.resetAllMocks();
  if (original === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = original;
});

describe("POST /api/workspace-invites/magic-link", () => {
  it("logs the provider's status and code, never the address, when the provider rejects (F-21)", async () => {
    from.mockReturnValue(pendingRow(true));
    signInWithOtp.mockResolvedValue({
      error: { status: 404, statusText: "Not Found", code: "NOT_FOUND", message: "invited@example.com not found" },
    } as never);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await post({ email: "invited@example.com" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(logged).toHaveBeenCalledWith("Workspace invite magic-link provider rejected request", {
      category: "magic_link_rejected",
      status: 404,
      code: "NOT_FOUND",
    });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("invited@example.com");
    logged.mockRestore();
  });

  it("mails an OTP when a pending invite exists for the email", async () => {
    from.mockReturnValue(pendingRow(true));

    const res = await post({ email: "invited@example.com" });

    expect(res.status).toBe(200);
    expect(signInWithOtp).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "invited@example.com",
        callbackURL: "https://app.example.com/auth/callback?locale=zh-HK",
      }),
    );
  });
  it("applies the same membership guard to email codes and never mails unknown recipients", async () => {
    signInRecipient.mockResolvedValue(false);
    expect(await (await post({ email: "nobody@example.com", delivery: "code" })).json()).toEqual({ ok: true });
    expect(sendCode).not.toHaveBeenCalled();
    signInRecipient.mockResolvedValue(true);
    expect((await post({ email: "MEMBER@example.com", delivery: "code" })).status).toBe(200);
    expect(sendCode).toHaveBeenCalledExactlyOnceWith({ email: "member@example.com", type: "sign-in" });
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it("allows only sign-in codes for the configured pilot address without membership", async () => {
    vi.stubEnv("PILOT_EMAIL_CODE_RECIPIENT", " Staff@example.test ");
    try {
      signInRecipient.mockResolvedValue(false);
      await post({ email: "unlisted@example.test", delivery: "code" });
      await post({ email: "staff@example.test" });
      await post({ email: "STAFF@example.test", delivery: "code" });
      expect(sendCode).toHaveBeenCalledExactlyOnceWith({ email: "staff@example.test", type: "sign-in" });
      expect(signInWithOtp).not.toHaveBeenCalled();
    } finally { vi.unstubAllEnvs(); }
  });

  it("mails a returning accepted member even after the pending invitation is consumed", async () => {
    from.mockResolvedValue(false);
    signInRecipient.mockResolvedValue(true);
    const res = await post({ email: "MEMBER@example.com" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(signInWithOtp).toHaveBeenCalledWith({ email: "member@example.com", callbackURL: "https://app.example.com/auth/callback?locale=zh-HK" });
  });
  // Local additions: locale and returnTo travel on the link; the origin falls
  // back to the request when NEXT_PUBLIC_SITE_URL is unset.
  it("carries the validated locale and returnTo, dropping unsafe values", async () => {
    from.mockReturnValue(pendingRow(true));

    await post({ email: "invited@example.com", locale: "zh-TW", returnTo: "/zh-TW/owner/select-workspace" });
    expect(signInWithOtp).toHaveBeenLastCalledWith(
      expect.objectContaining({
        callbackURL:
            "https://app.example.com/auth/callback?locale=zh-TW&returnTo=%2Fzh-TW%2Fowner%2Fselect-workspace",
      }),
    );

    await post({ email: "invited@example.com", locale: "xx", returnTo: "//evil.example" });
    expect(signInWithOtp).toHaveBeenLastCalledWith(
      expect.objectContaining({
        callbackURL: "https://app.example.com/auth/callback?locale=zh-HK",
      }),
    );
  });

  it("uses the request origin when NEXT_PUBLIC_SITE_URL is unset", async () => {
    delete process.env.NEXT_PUBLIC_SITE_URL;
    from.mockReturnValue(pendingRow(true));

    await post({ email: "invited@example.com" });
    expect(signInWithOtp).toHaveBeenLastCalledWith(
      expect.objectContaining({
        callbackURL: "https://app.test/auth/callback?locale=zh-HK",
      }),
    );
  });

  it("returns ok without mailing when no pending invite exists, to avoid enumeration", async () => {
    from.mockReturnValue(pendingRow(false));

    const res = await post({ email: "nobody@example.com" });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(signInWithOtp).not.toHaveBeenCalled();
  });

  it("rejects a malformed email", async () => {
    const res = await post({ email: "not-an-email" });
    expect(res.status).toBe(400);
  });

  it("is rate limited per email", async () => {
    rateLimit.mockResolvedValue({ allowed: false, unavailable: false, retryAfterSeconds: 30 });

    const res = await post({ email: "invited@example.com" });
    expect(res.status).toBe(429);
  });
  it("keeps the allowlisted email method for SDK callers and remains neutral for older callers", async () => {
    from.mockReturnValue(pendingRow(true));
    await post({ email: "invited@example.com", locale: "en", returnTo: "/en/owner/shop", method: "email" });
    expect(signInWithOtp).toHaveBeenLastCalledWith(expect.objectContaining({
      callbackURL: "https://app.example.com/auth/callback?locale=en&returnTo=%2Fen%2Fowner%2Fshop&method=email",
    }));
  });
});
