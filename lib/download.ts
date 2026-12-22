/**
 * Browser-only helpers for the delivery card (CLAUDE.md Phase 4 item 3):
 * The server owns delivery eligibility and accounting. Clipboard permission
 * can be requested immediately, but content waits for the server receipt.
 */
export function downloadText(filename: string, content: string, type = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/**
 * Call synchronously inside the click handler. WebKit can drop permission
 * across an await. A promise-backed item keeps the gesture while the server
 * validates the exact version. Refusals reject the item, never write blank text.
 */
export function beginClipboardWrite(authorized: Promise<string | null>): Promise<boolean> | undefined {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.write || typeof ClipboardItem === "undefined") return;
    const data = authorized.then(text => {
      if (text === null) throw new Error("copy_cancelled");
      return new Blob([text], { type: "text/plain" });
    });
    // Some browsers reject the write without consuming the item promise.
    void data.catch(() => {});
    const item = new ClipboardItem({ "text/plain": data });
    return navigator.clipboard.write([item]).then(() => true, () => false);
  } catch {
    // Older engines can expose ClipboardItem but reject promised values.
    return;
  }
}

/** Compatibility path, called only after a successful export response. */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  if (typeof document === "undefined") return false;
  const previous = document.activeElement;
  const textarea = document.createElement("textarea");
  let supplied = false;
  function onCopy(event: ClipboardEvent) {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    supplied = true;
  }
  try {
    // Keep the selection inside the review's focus trap.
    const dialog = previous?.closest('[role="dialog"]') ??
      document.querySelector('[role="dialog"][aria-modal="true"]:not([inert])');
    textarea.value = text;
    textarea.readOnly = true;
    textarea.tabIndex = -1;
    textarea.style.cssText = "position:fixed;opacity:0;pointer-events:none";
    (dialog ?? document.body).appendChild(textarea);
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.addEventListener("copy", onCopy);
    return document.execCommand("copy") && supplied;
  } catch {
    return false;
  } finally {
    textarea.removeEventListener("copy", onCopy);
    textarea.remove();
    if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
  }
}
