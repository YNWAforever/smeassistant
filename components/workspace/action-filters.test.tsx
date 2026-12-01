// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => "/en/owner/shop/actions",
  useSearchParams: () => new URLSearchParams("location=primary&channel=google&view=drafts&q=previous&cursor=old&open=old-task&version=old-version"),
}));
import { ActionSearch } from "./action-filters";

beforeEach(() => push.mockClear());
afterEach(cleanup);

it.each([
  ["  100%_literal  ", { q: "100%_literal" }],
  ["   ", {}],
])("starts a fresh search for %j in the same scope and closes the old preview", (draft, filters) => {
  render(<ActionSearch value="previous" label="Search title and summary" submitLabel="Search" />);
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  expect(push).toHaveBeenCalledTimes(1);
  const url = new URL(push.mock.calls[0][0], "https://fixture.example.test");
  expect(url.pathname).toBe("/en/owner/shop/actions");
  expect(Object.fromEntries(url.searchParams)).toEqual({ location: "primary", channel: "google", view: "drafts", ...filters });
});
