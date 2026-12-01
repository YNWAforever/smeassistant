export const MAX_ASSET_BYTES = 5 * 1024 * 1024;
export const MAX_ASSET_ALT_TEXT_LENGTH = 500;

/** Assets accepts images and PDFs. Conversation text has its own upload endpoint. */
export const ALLOWED_ASSET_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "application/pdf": "pdf",
};

export function isAllowedMime(mime: string): boolean {
  return Object.prototype.hasOwnProperty.call(ALLOWED_ASSET_MIME, mime);
}
