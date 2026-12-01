import { DatabaseError } from "pg";
import { assetRepository } from "@/lib/repositories/assets";
import { createPrivateBlobStorage } from "@/lib/storage/private-blob";
import type { Locale } from "@/lib/locale";
import type { LocationSummary } from "@/lib/workspace/queries";
import { ALLOWED_ASSET_MIME } from "@/lib/workspace/asset-upload-policy";

export { ALLOWED_ASSET_MIME, isAllowedMime, MAX_ASSET_BYTES } from "@/lib/workspace/asset-upload-policy";

/**
 * Brand assets (CLAUDE.md §3.3 `assets`, Phase 4 item 4). Files live in the
 * private `workspace-assets` bucket under `${workspaceId}/${assetId}/${filename}`;
 * the row is the source of truth for rights. Upload never implies permission
 * to publish: `rights_status` starts at `needs_review` and only an explicit
 * PATCH sets `rights_confirmed_at`. The caller has already authorised the
 * member (service-role client, §3.9); this module does no auth of its own.
 */
export const ASSET_BUCKET = "workspace-assets";
/** Same private asset store; these immutable originals are accessible only via scoped extracts. */
export const CONVERSATION_DOCUMENT_SEGMENT = "__conversation_document__";
export function isConversationDocumentPath(path: string): boolean { return path.split("/")[2] === CONVERSATION_DOCUMENT_SEGMENT; }
export const SIGNED_URL_SECONDS = 60;

export type AssetKind = "image" | "document" | "menu";
export type RightsStatus = "approved" | "needs_review" | "rejected";

/** Filename support is broader than the legacy upload allowlist. */
const ASSET_FILENAME_EXTENSIONS: Record<string, string> = {
  ...ALLOWED_ASSET_MIME,
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
};

export const ASSET_KINDS: AssetKind[] = ["image", "document", "menu"];

export interface AssetRow {
  id: string;
  workspace_id: string;
  location_id: string | null;
  kind: AssetKind;
  storage_path: string;
  filename: string;
  alt_text: string | null;
  rights_status: RightsStatus;
  rights_confirmed_at: string | null;
  uploaded_by: string | null;
  created_at: string;
}

export interface AssetItem extends AssetRow {
  /** 60-second signed URL for the thumbnail/preview; null when signing failed or was skipped. */
  signedUrl: string | null;
  locationName: string | null;
}

export function isAssetKind(value: unknown): value is AssetKind {
  return typeof value === "string" && (ASSET_KINDS as string[]).includes(value);
}

/** Keep the user's name readable but path-safe: no separators, no control chars, bounded length, extension from the mime type when missing. */
export function safeFilename(name: string, mime: string): string {
  const ext = ASSET_FILENAME_EXTENSIONS[mime] ?? "bin";
  const trimmed = name.split(/[\\/]/).pop() ?? "";
  let cleaned = trimmed.replace(/[\x00-\x1f"'<>?*:|%#]/g, "").replace(/\s+/g, "-").replace(/^\.+/, "").slice(0, 120);
  if (!cleaned) cleaned = `asset.${ext}`;
  if (!/\.[A-Za-z0-9]{2,5}$/.test(cleaned)) cleaned = `${cleaned}.${ext}`;
  return cleaned;
}

export function storagePathFor(workspaceId: string, assetId: string, filename: string): string {
  return `${workspaceId}/${assetId}/${filename}`;
}

export async function listAssets(
  workspaceId: string,
  locations: Array<Pick<LocationSummary, "id" | "name">> = [],
  opts: { signedUrls?: boolean } = {},
): Promise<AssetItem[]> {
  const rows = (await assetRepository().list(workspaceId)).filter(row => !isConversationDocumentPath(row.storage_path));
  const byLocation = new Map(locations.map(l => [l.id, l.name]));
  return Promise.all(rows.map(async row => ({ ...row,
    signedUrl: opts.signedUrls !== false && row.storage_path.startsWith(`${workspaceId}/${row.id}/`) ? await signedUrlFor(row.storage_path) : null,
    locationName: row.location_id ? byLocation.get(row.location_id) ?? null : null,
  })));
}
/**
 * Which approved assets an action may attach (P2.3 item 15).
 *
 * The convention is the one `components/workspace/assets-view.tsx` already
 * uses, and getting it backwards is the trap here: `location_id === null`
 * means the asset belongs to the WHOLE workspace and is usable everywhere --
 * it is not an unscoped orphan to be filtered out. Only a location-scoped
 * asset is restricted, and then to its own location.
 *
 * An all-locations action (`actionLocationId === null`) therefore gets the
 * workspace-wide assets only: its output goes everywhere, so one shop's photo
 * would be wrong on the others.
 */
export function assetUsableByAction(
  asset: { location_id: string | null },
  actionLocationId: string | null,
  locationScope: readonly string[] | null,
): boolean {
  if (asset.location_id === null) return true;
  if (asset.location_id !== actionLocationId) return false;
  return locationScope === null || locationScope.includes(asset.location_id);
}

/** Only a manager carries a location scope; owners and viewers see the workspace. */
export function assetLocationScope(membership: { role: string; locationScope?: readonly string[] | null }): readonly string[] | null {
  return membership.role === "manager" && membership.locationScope ? membership.locationScope : null;
}

/** A branch-scoped manager can edit assets only at an assigned branch. */
export function canEditAssetAtLocation(
  membership: Parameters<typeof assetLocationScope>[0],
  locationId: string | null,
): boolean {
  if (membership.role === "viewer") return false;
  const scope = assetLocationScope(membership);
  return scope === null || (locationId !== null && scope.includes(locationId));
}

export async function signedUrlFor(storagePath: string): Promise<string | null> {
  if (isConversationDocumentPath(storagePath)) return null;
  try { return await createPrivateBlobStorage().sign(ASSET_BUCKET, storagePath, SIGNED_URL_SECONDS); }
  catch { return null; }
}

export interface AssetUploadAudit {
  locale: Locale | null;
  ip_hash?: string;
  kind: AssetKind;
  filename: string;
  bytes: number;
  content_type: string;
}

export interface InsertAssetInput {
  workspaceId: string;
  locationId: string | null;
  kind: AssetKind;
  filename: string;
  contentType: string;
  bytes: Uint8Array | ArrayBuffer | Blob;
  altText: string | null;
  uploadedBy: string;
  locale: Locale | null;
  ipHash: string | null;
  /** Scoped retry identity, when supplied. Defaults to crypto.randomUUID(). */
  id?: string;
}

/** Upload privately, then persist the asset and its audit event in one statement. */
export async function insertAsset(input: InsertAssetInput): Promise<AssetRow> {
  const assetId = input.id ?? crypto.randomUUID();
  const filename = safeFilename(input.filename, input.contentType);
  const storagePath = storagePathFor(input.workspaceId, assetId, filename);
  const storage = createPrivateBlobStorage();
  try { await storage.upload(ASSET_BUCKET, storagePath, input.bytes, { contentType: input.contentType, overwrite: false }); }
  catch { throw new Error("asset_storage_upload_failed"); }
  const row = {
    id: assetId,
    workspace_id: input.workspaceId,
    location_id: input.locationId,
    kind: input.kind,
    storage_path: storagePath,
    filename,
    alt_text: input.altText,
    rights_status: "needs_review" as RightsStatus,
    rights_confirmed_at: null,
    uploaded_by: input.uploadedBy,
  };
  const repository = assetRepository();
  try {
    return await repository.insert(row, {
      locale: input.locale,
      ...(input.ipHash ? { ip_hash: input.ipHash } : {}),
      kind: row.kind,
      filename,
      bytes: input.bytes instanceof Blob ? input.bytes.size : input.bytes.byteLength,
      content_type: input.contentType,
    });
  } catch (error) {
    const locationRejected = error instanceof Error && error.message === "asset_location_invalid";
    // PostgreSQL reports a statement rejection as ERROR. A disconnect or
    // uncertain transaction outcome can arrive after the commit.
    const insertRejected = error instanceof DatabaseError && error.severity === "ERROR" &&
      error.code !== "40003" && !error.code?.startsWith("08");
    // A retry sharing the same ID and path must never remove the winning upload's bytes.
    const retryConflict = input.id !== undefined && error instanceof DatabaseError && error.code === "23505";
    if (locationRejected || (insertRejected && !retryConflict)) {
      await storage.remove(ASSET_BUCKET, [storagePath]).catch(() => {
        console.error("[workspace/assets] upload cleanup failed", { category: "asset_upload_cleanup_failed" });
      });
    } else {
      const committed = await repository.get(input.workspaceId, assetId).catch(() => null);
      if (committed?.storage_path === storagePath && committed.uploaded_by === input.uploadedBy) return committed;
      // A read can miss an in-flight commit. Keep the object private until its
      // database outcome is known so a valid asset never loses its bytes here.
      console.error("[workspace/assets] upload outcome unknown", { category: "asset_upload_outcome_unknown" });
    }
    throw new Error("asset_insert_failed");
  }
}

export interface UpdateRightsInput {
  workspaceId: string;
  assetId: string;
  locationId: string | null;
  rightsStatus: "approved" | "rejected";
  idempotencyKey?: string;
  altText?: string | null;
  actorId: string;
  locale: Locale | null;
  ipHash: string | null;
}

/** Records the decision and its audit event for the authorized asset location. */
export async function updateAssetRights(input: UpdateRightsInput): Promise<AssetRow | null> {
  return assetRepository().updateRights(input);
}
export async function getAsset(workspaceId: string, assetId: string): Promise<AssetRow | null> {
  const row = await assetRepository().get(workspaceId, assetId);
  return row && !isConversationDocumentPath(row.storage_path) ? row : null;
}
