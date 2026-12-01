import { expect, it } from "vitest";
import { actionFromQueueHref, returnToActionQueueHref } from "./action-queue-links";

const base = "/zh-HK/owner/kam-man-house";
const origin = "http://localhost";

it("round-trips the search, filters and page from a scoped queue", () => {
  const href = actionFromQueueHref(base, "test-action", "primary", {
    location: "primary", view: "drafts", channel: "google", status: "ready",
    q: "回覆評論 & 茶", assignee: "unassigned", due: "today", pageSize: 10, cursor: "page-token",
  });
  const detail = new URL(href, origin);
  expect(detail.pathname).toBe(`${base}/actions/test-action`);
  expect(detail.searchParams.get("location")).toBe("primary");
  const back = new URL(returnToActionQueueHref(base, "primary", detail.searchParams.get("queue") ?? undefined), origin);
  expect(back.pathname).toBe(`${base}/actions`);
  expect(Object.fromEntries(back.searchParams)).toEqual({
    location: "primary", view: "drafts", channel: "google", status: "ready",
    q: "回覆評論 & 茶", assignee: "unassigned", due: "today", pageSize: "10", cursor: "page-token",
  });
});

it("keeps the server-resolved location and drops the other location's cursor", () => {
  const raw = new URLSearchParams({ location: "other", cursor: "wrong-scope", open: "old-panel", version: "old-version", returnTo: "//outside.test", q: "回覆" });
  const back = new URL(returnToActionQueueHref(base, "primary", raw.toString()), origin);
  expect(back.origin).toBe(origin);
  expect(back.pathname).toBe(`${base}/actions`);
  expect(Object.fromEntries(back.searchParams)).toEqual({ location: "primary", q: "回覆" });
});

it.each(["all", "other"])("returns from a due task to the Due view at %s", location => {
  const detail = new URL(actionFromQueueHref(base, "test-action", location, { view: "due" }), origin);
  expect(detail.searchParams.get("location")).toBe(location);
  expect(returnToActionQueueHref(base, location, detail.searchParams.get("queue") ?? undefined)).toBe(`${base}/actions?location=${location}&view=due`);
});

it("keeps the plain location-only link for unfiltered queues and direct tasks", () => {
  expect(actionFromQueueHref(base, "test-action", "primary", { location: "primary", view: "all" })).toBe(`${base}/actions/test-action?location=primary`);
  expect(returnToActionQueueHref(base, "primary")).toBe(`${base}/actions?location=primary`);
});
