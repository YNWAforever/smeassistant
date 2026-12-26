import { describe, expect, it } from "vitest";
import {
  INSTAGRAM_PUBLISH_MAX_DURATION_MS,
  INSTAGRAM_RECONCILE_AFTER_MS,
  RECONCILE_AFTER_MS,
} from "./timing";

describe("publishing reconciliation horizon", () => {
  it("keeps Google's existing 60 s horizon and gives Instagram twice its full route ceiling", () => {
    expect(RECONCILE_AFTER_MS).toBe(60_000);
    expect(INSTAGRAM_PUBLISH_MAX_DURATION_MS).toBe(60_000);
    expect(INSTAGRAM_RECONCILE_AFTER_MS).toBe(120_000);
    expect(INSTAGRAM_RECONCILE_AFTER_MS).toBeGreaterThanOrEqual(INSTAGRAM_PUBLISH_MAX_DURATION_MS * 2);
  });
});
