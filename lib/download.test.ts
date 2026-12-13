// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { beginClipboardWrite, copyToClipboard, downloadText } from "./download";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "execCommand");
  Reflect.deleteProperty(navigator, "clipboard");
});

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
});

describe("beginClipboardWrite", () => {
  function pendingClipboard() {
    const write = vi.fn(async ([item]: { data: Record<string, Promise<Blob>> }[]) => {
      const blob = await item.data["text/plain"];
      expect(blob.type).toBe("text/plain");
      return blob.size;
    });
    vi.stubGlobal("ClipboardItem", class {
      constructor(public data: Record<string, Promise<Blob>>) {}
    });
    Object.defineProperty(navigator, "clipboard", { value: { write }, configurable: true });
    return write;
  }

  it("starts the platform write on the click stack but waits for the authorized text", async () => {
    const write = pendingClipboard();
    let authorize!: (text: string) => void;
    const receipt = new Promise<string>(resolve => { authorize = resolve; });
    const result = beginClipboardWrite(receipt);
    expect(write).toHaveBeenCalledOnce();
    authorize("午餐😋\nHK$88");
    expect(await result).toBe(true);
    expect(await write.mock.results[0].value).toBe(new Blob(["午餐😋\nHK$88"]).size);
  });

  it("rejects an unauthorized payload instead of copying an empty string", async () => {
    const write = pendingClipboard();
    expect(await beginClipboardWrite(Promise.resolve(null))).toBe(false);
    await expect(write.mock.results[0].value).rejects.toThrow();
  });

  it("handles a browser refusing the write before reading the payload", async () => {
    const write = pendingClipboard();
    write.mockRejectedValueOnce(new Error("permission denied"));
    expect(await beginClipboardWrite(Promise.resolve(null))).toBe(false);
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
    const setData = vi.fn();
    document.execCommand = vi.fn(() => {
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData } });
      document.activeElement?.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(await copyToClipboard("hi")).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", "hi");
    document.execCommand = vi.fn(() => true);
    expect(await copyToClipboard("not transferred")).toBe(false);
    document.execCommand = vi.fn(() => { throw new Error("nope"); });
    expect(await copyToClipboard("hi")).toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
  });
});
