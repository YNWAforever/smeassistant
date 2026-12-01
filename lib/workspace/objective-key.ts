import { createHash } from "node:crypto";

const PHOTO_SEPARATOR = ":photo:";
const PHOTO_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function objectiveKeyPrefix(workspaceId: string, locationId: string | null, templateKey: string): string {
  return `${workspaceId}:${locationId ?? "all"}:${templateKey}:objective:`;
}

/** One open objective task per objective and, for a photo handoff, selected photo. */
export function objectiveDedupeKey(
  workspaceId: string,
  locationId: string | null,
  templateKey: string,
  objective: string,
  captionPhotoId?: string,
): string {
  const hash = createHash("sha256")
    .update(objective.trim().toLowerCase())
    .digest("hex")
    .slice(0, 8);
  const key = `${objectiveKeyPrefix(workspaceId, locationId, templateKey)}${hash}`;
  return captionPhotoId ? `${key}${PHOTO_SEPARATOR}${captionPhotoId}` : key;
}

/** Recovers the photo the owner started from before they submit any caption inputs. */
export function captionPhotoFromObjectiveKey(key: string | undefined, workspaceId: string, locationId: string | null): string | null {
  const prefix = objectiveKeyPrefix(workspaceId, locationId, "social-post").toLowerCase();
  const normalizedKey = key?.toLowerCase();
  if (!normalizedKey?.startsWith(prefix)) return null;
  const [hash, photoId, ...extra] = normalizedKey.slice(prefix.length).split(PHOTO_SEPARATOR);
  return !extra.length && /^[0-9a-f]{8}$/.test(hash) && photoId && PHOTO_ID.test(photoId) ? photoId : null;
}
