// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyToClipboard, downloadText } from "./download";

afterEach(() => vi.restoreAllMocks());

describe("downloadText", () => {
  it("creates an object URL, clicks a download anchor and revokes the URL", () => {
    const create = vi.fn(() => "blob:mock");
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadText("draft.md", "# Hello", "text/markdown;charset=utf-8");

    expect(create).toHaveBeenCalledWith(expect.any(Blob));
    expect(click).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:mock");
  });

  it("revokes the object URL if the browser fails to start the download", () => {
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:failed"), revokeObjectURL: revoke });
    const error = new Error("Download start failed");
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => { throw error; });

    expect(() => downloadText("draft.md", "# Hello")).toThrow(error);
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:failed");
  });
});

describe("copyToClipboard", () => {
  it("uses the async clipboard when available", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    expect(await copyToClipboard("hi")).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hi");
  });

  it("falls back to execCommand and reports false when everything fails", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    document.execCommand = vi.fn(() => true);
    expect(await copyToClipboard("hi")).toBe(true);
    document.execCommand = vi.fn(() => { throw new Error("nope"); });
    expect(await copyToClipboard("hi")).toBe(false);
    expect(document.body.querySelector("textarea")).toBeNull();
  });

  it("restores focus if the legacy clipboard temporarily moves it to the textarea", async () => {
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    document.execCommand = vi.fn(() => {
      document.body.querySelector("textarea")?.focus();
      return false;
    });
    try {
      expect(await copyToClipboard("hi")).toBe(false);
      expect(document.activeElement).toBe(button);
    } finally {
      button.remove();
    }
  });
});
