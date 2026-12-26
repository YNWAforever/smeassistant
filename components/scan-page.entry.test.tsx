// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Children, type ReactElement, type ReactNode } from "react";

const nav = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => nav }));
vi.mock("@/components/product-ui", () => ({ PublicPageFrame: ({ children }: { children: ReactNode }) => children }));
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (value: string) => void; children: ReactNode }) => {
    const [trigger, content] = Children.toArray(children) as ReactElement<{ id?: string; children?: ReactNode }>[];
    return <select id={trigger.props.id} value={value} onChange={event => onValueChange(event.target.value)}><option value="" />{content}</select>;
  },
  SelectTrigger: () => null, SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import { ScanPage } from "./scan-page";
import { copy } from "@/lib/copy";
import { scanEntryCopy } from "@/lib/copy-scan-entry";
import { t } from "@/lib/i18n";

const MAPS_URL = "https://maps.app.goo.gl/fixtureBranch";
const JOB = "11111111-2222-4333-8444-555555555555";
const candidate = {
  id: "merchant-fixture", provider: "serpapi", name: "Fixture Branch", alternateNames: [],
  address: "Fixture Road", permanentlyClosed: false, placeId: "ChIJ_fixture_branch",
  market: "HK", matchConfidence: "high",
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  nav.push.mockClear();
});

it("uses one visible business-or-link input and offers wrong business only after a result", async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input).includes("/api/business/search")) {
      return Response.json({ outcome: "SUCCESS", candidates: [candidate] });
    }
    return Response.json({ outcome: "NO_RESULTS", candidates: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const c = copy.en.funnel.scan;
  render(<ScanPage locale="en" initialMarket="hk" consentPolicyVersion="fixture-policy" />);
  const field = screen.getByLabelText(c.businessLabel);
  expect(screen.getAllByRole("textbox")).toEqual([field]);
  expect(document.querySelector("#scan-maps-url")).toBeNull();
  fireEvent.change(field, { target: { value: "Fixture Cafe" } });
  expect(field).toHaveValue("Fixture Cafe");
  fireEvent.change(field, { target: { value: MAPS_URL } });
  expect(field).toHaveValue(MAPS_URL);
  expect(screen.getAllByRole("textbox")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: scanEntryCopy.en.wrongBusiness })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: c.searchButton }));
  expect(await screen.findByText(candidate.name)).toBeInTheDocument();
  const searchCall = fetch.mock.calls.find(([url]) => String(url).includes("/api/business/search"));
  expect(JSON.parse(String((searchCall?.[1] as RequestInit | undefined)?.body))).toMatchObject({
    query: "Google Maps merchant", market: "HK", mapsUrl: MAPS_URL,
  });
  const wrong = await screen.findByRole("button", { name: scanEntryCopy.en.wrongBusiness });
  fireEvent.click(wrong);
  expect(screen.queryByText(candidate.name)).toBeNull();
  expect(field).toHaveValue(MAPS_URL);
});

it("keeps manual entry secondary, starts with a name, and preserves market, locale and intent", async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input).includes("/api/scan/start")) return Response.json({ jobId: JOB });
    return Response.json({ outcome: "NO_RESULTS", candidates: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const c = copy["zh-TW"].funnel.scan;
  render(<ScanPage locale="zh-TW" initialMarket="tw" initialIntent="review-response" consentPolicyVersion="fixture-policy" />);
  const field = screen.getByLabelText(c.businessLabel);
  fireEvent.change(field, { target: { value: MAPS_URL } });
  fireEvent.click(screen.getByRole("button", { name: c.manualEntry }));
  expect(field).toHaveValue("");
  expect(screen.getByText(c.manualTitle)).toBeInTheDocument();
  fireEvent.change(field, { target: { value: "Fixture Manual Shop" } });
  fireEvent.click(screen.getByRole("button", { name: c.continue }));
  const industry = screen.getByLabelText(t("zh-TW", "scanner.industryLabel")) as HTMLSelectElement;
  const district = screen.getByLabelText(t("zh-TW", "scanner.districtLabel")) as HTMLSelectElement;
  fireEvent.change(industry, { target: { value: industry.options[1].value } });
  fireEvent.change(district, { target: { value: district.options[1].value } });
  fireEvent.click(screen.getByRole("button", { name: c.continue }));
  fireEvent.click(screen.getByRole("button", { name: c.continue }));
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: c.start }));
  await waitFor(() => expect(nav.push).toHaveBeenCalledWith(`/zh-TW/scanning/${JOB}?market=tw`));
  const start = fetch.mock.calls.find(([url]) => String(url).includes("/api/scan/start"));
  const payload = JSON.parse(String((start?.[1] as RequestInit | undefined)?.body));
  expect(payload).toMatchObject({
    business_name: "Fixture Manual Shop", market: "TW", locale: "zh-TW",
    manual_entry: true, intent: "review-response",
  });
  expect(payload).not.toHaveProperty("maps_url");
});

it("confirms the matching branch from a Maps link and exposes one confirmed action", async () => {
  const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    if (String(input).includes("/api/business/search")) return Response.json({ outcome: "SUCCESS", candidates: [candidate] });
    return Response.json({ outcome: "NO_RESULTS", candidates: [] });
  });
  vi.stubGlobal("fetch", fetch);
  const c = copy.en.funnel.scan;
  render(<ScanPage locale="en" initialMarket="hk" consentPolicyVersion="fixture-policy" />);
  const field = screen.getByLabelText(c.businessLabel);
  fireEvent.change(field, { target: { value: MAPS_URL } });
  fireEvent.click(screen.getByRole("button", { name: c.searchButton }));
  expect(await screen.findByText(candidate.name)).toBeInTheDocument();
  expect(screen.getByText(candidate.address)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: c.select }));
  expect(field).toHaveValue(candidate.name);
  expect(screen.getByRole("button", { name: new RegExp(c.selected) })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: scanEntryCopy.en.wrongBusiness })).toBeInTheDocument();
});
