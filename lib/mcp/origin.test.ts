import { describe, expect, it } from "vitest";

import { mcpAppOrigin } from "./origin";

describe("mcpAppOrigin", () => {
  it("returns a bare origin, dropping whitespace, slash and path", () => {
    expect(mcpAppOrigin({ APP_ORIGIN: " https://kinnso.test/ " })).toBe("https://kinnso.test");
    expect(mcpAppOrigin({ APP_ORIGIN: "https://kinnso.test/en/x?y=1" })).toBe("https://kinnso.test");
    expect(mcpAppOrigin({ APP_ORIGIN: "http://localhost:3000" })).toBe("http://localhost:3000");
  });
  it("is null when unset, blank, unparseable or not http(s)", () => {
    expect(mcpAppOrigin({})).toBeNull();
    expect(mcpAppOrigin({ APP_ORIGIN: "  " })).toBeNull();
    expect(mcpAppOrigin({ APP_ORIGIN: "not a url" })).toBeNull();
    expect(mcpAppOrigin({ APP_ORIGIN: "ftp://kinnso.test" })).toBeNull();
  });
});
