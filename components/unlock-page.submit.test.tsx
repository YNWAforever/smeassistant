// @vitest-environment jsdom
import { LEGAL_POLICY_VERSION } from "@/lib/legal/policy";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";

const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation, usePathname: () => "/en/unlock/fixture", useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/product-ui", () => ({ PublicPageFrame: ({ children }: { children: ReactNode }) => children }));

import { copy, type PrototypeLocale } from "@/lib/copy";
import { UnlockPage } from "@/components/unlock-page";
import { unlockConsentCopy } from "@/lib/copy-unlock-consent";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

// A failed unlock showed the server's own error string to the owner.
it.each(["en", "zh-HK", "zh-TW"] as PrototypeLocale[])("shows its own copy, not the server's error, when unlock fails (%s)", async (locale) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ error: "unlock_failed: complete_report_unlock raised" }) }));
  const c = copy[locale].funnel.unlock;
  render(<UnlockPage locale={locale} slug="fixture" market="hk" consentPolicyVersion={LEGAL_POLICY_VERSION} />);
  fireEvent.change(document.getElementById("unlock-contact")!, { target: { value: "owner@example.com" } });
  const email = document.getElementById("unlock-channel-email");
  if (email) fireEvent.click(email);
  fireEvent.change(document.getElementById("unlock-contact")!, { target: { value: "owner@example.com" } });
  fireEvent.click(document.getElementById("delivery-consent")!);
  fireEvent.click(screen.getByRole("button", { name: new RegExp(c.submit) }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain(c.errors.failed);
  expect(alert.textContent).not.toContain("complete_report_unlock");
  expect(document.activeElement).toBe(alert);
});

it.each(["en", "zh-HK", "zh-TW"] as const)("requires fresh separate permissions after a stale policy response (%s)", async locale => {
  const fetcher = vi.fn().mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ error: "consent_policy_stale" }) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ ok: true, reportUrl: `/${locale}/r/fixture` }) });
  vi.stubGlobal("fetch", fetcher);
  const c = copy[locale].funnel.unlock;
  const view = render(<UnlockPage locale={locale} slug="fixture" market="hk" consentPolicyVersion="old-published-version" />);
  fireEvent.click(document.getElementById("unlock-channel-email")!);
  fireEvent.change(document.getElementById("unlock-contact")!, { target: { value: "owner@example.com" } });
  for (const id of ["delivery-consent", "discussion-consent", "marketing-consent"]) fireEvent.click(document.getElementById(id)!);
  fireEvent.click(screen.getByRole("button", { name: c.submit }));
  expect(await screen.findByRole("alert")).toHaveTextContent(unlockConsentCopy[locale].stale);
  expect(navigation.refresh).toHaveBeenCalledOnce();
  expect(navigation.push).not.toHaveBeenCalled();
  expect(screen.getByRole("textbox", { name: c.contactLabels.email })).toHaveValue("owner@example.com");
  for (const id of ["delivery-consent", "discussion-consent", "marketing-consent"]) expect(document.getElementById(id)).not.toBeChecked();
  view.rerender(<UnlockPage locale={locale} slug="fixture" market="hk" consentPolicyVersion="current-published-version" />);
  fireEvent.click(screen.getByRole("button", { name: c.submit }));
  expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(document.getElementById("delivery-consent")!);
  fireEvent.click(screen.getByRole("button", { name: c.submit }));
  await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/${locale}/r/fixture`));
  const payload = JSON.parse(fetcher.mock.calls[1][1].body);
  expect(payload).toMatchObject({ consent_policy_version: "current-published-version", report_delivery: true, scan_discussion: false, marketing: false });
});
