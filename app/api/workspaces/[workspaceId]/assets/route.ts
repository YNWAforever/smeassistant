import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { isLocale } from "@/lib/locale";
import { enforceRateLimit, rateLimitedResponse } from "@/lib/security/rate-limit";
import { canEditAssetAtLocation, getAsset, insertAsset, isAllowedMime, isAssetKind, listAssets, MAX_ASSET_BYTES, safeFilename, signedUrlFor, storagePathFor } from "@/lib/workspace/assets";
import { completionId } from "@/lib/workspace/completion-id";
import { MAX_ASSET_ALT_TEXT_LENGTH } from "@/lib/workspace/asset-upload-policy";
import { ipHashFor } from "@/lib/workspace/audit";
import { loadWorkspaceContext } from "@/lib/workspace/queries";

/**
 * GET  /api/workspaces/[workspaceId]/assets            → { assets: AssetItem[] } (any accepted member; 60 s signed URLs)
 * POST /api/workspaces/[workspaceId]/assets (multipart: file, kind, location_id?, alt_text?, locale?, upload_key?)
 *   → 201 { assetId, signedUrl }, or 200 with the same fields when replaying an existing upload.
 *   owner / manager-in-scope for `location_id` (§3.9); 5 MB and the bucket's
 *   mime allowlist enforced here as well as by Storage; storage path
 *   `${workspaceId}/${assetId}/${filename}`; audit `asset.uploaded` (§3.11).
 *   Rights start at needs_review: upload is never permission to publish.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function bad(error: string, status = 400): Response {
  return NextResponse.json({ error }, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

export async function GET(_req: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return bad("unavailable", 503);
  if (!auth.ok) return bad(auth.code, auth.status);
  try {
    const ctx = await loadWorkspaceContext(auth.membership);
    const assets = await listAssets(workspaceId, ctx.locations);
    return NextResponse.json({ assets });
  } catch {
    console.error("[api/workspaces/assets] list failed", { category: "asset_list_failed" });
    return bad("unavailable", 503);
  }
}

export async function POST(req: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return bad("not_found", 404);

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return bad("invalid_multipart");
  }
  const file = form.get("file");
  const kind = form.get("kind");
  const rawLocation = form.get("location_id");
  const rawAlt = form.get("alt_text");
  const rawLocale = form.get("locale");
  const uploadKey = form.get("upload_key");
  if (uploadKey !== null && (typeof uploadKey !== "string" || !UUID.test(uploadKey))) return bad("invalid_upload_key");
  const locationId = typeof rawLocation === "string" && rawLocation.trim() ? rawLocation.trim() : null;
  const altText = typeof rawAlt === "string" && rawAlt.trim() ? rawAlt.trim().slice(0, MAX_ASSET_ALT_TEXT_LENGTH) : null;
  const locale = typeof rawLocale === "string" && isLocale(rawLocale) ? rawLocale : null;
  if (!(file instanceof Blob)) return bad("file_required");
  if (!isAssetKind(kind)) return bad("invalid_kind");
  if (locationId && !UUID.test(locationId)) return bad("invalid_location");
  if (!isAllowedMime(file.type)) return bad("unsupported_type", 415);
  if (file.size <= 0) return bad("empty_file");
  if (file.size > MAX_ASSET_BYTES) return bad("file_too_large", 413);

  // Role + location scope before any storage work (guardrail 9).
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "manager", ...(locationId ? { locationId } : {}) }));
  if (!auth) return bad("unavailable", 503);
  if (!auth.ok) return bad(auth.code, auth.status);
  if (!canEditAssetAtLocation(auth.membership, locationId)) return bad("forbidden", 403);

  const limit = await enforceRateLimit({ req, scope: "asset_upload", identifiers: [auth.user.id], failClosed: true });
  if (!limit.allowed) return rateLimitedResponse(limit.retryAfterSeconds);

  try {
    if (locationId) {
      const ctx = await loadWorkspaceContext(auth.membership);
      if (!ctx.locations.some((l) => l.id === locationId)) return bad("invalid_location");
    }
    const filename = file instanceof File && file.name ? file.name : `asset.${file.type.split("/")[1] ?? "bin"}`;
    // An unchanged submission uses the same database ID and private object path.
    const uploadBytes = uploadKey ? await file.arrayBuffer() : null;
    const assetId = uploadKey && uploadBytes ? completionId(
      "asset-upload", workspaceId, auth.user.id, uploadKey.toLowerCase(), locationId ?? "", kind,
      filename, file.type, altText ?? "", locale ?? "", createHash("sha256").update(new Uint8Array(uploadBytes)).digest("hex"),
    ) : undefined;
    const readCommitted = async () => {
      if (!assetId) return null;
      const asset = await getAsset(workspaceId, assetId);
      if (asset && (asset.uploaded_by !== auth.user.id || asset.location_id !== locationId || asset.kind !== kind ||
        asset.storage_path !== storagePathFor(workspaceId, assetId, safeFilename(filename, file.type)))) {
        throw new Error("asset_upload_identity_mismatch");
      }
      return asset;
    };
    const receipt = async (asset: { id: string; storage_path: string }, status: 200 | 201) => NextResponse.json({
      assetId: asset.id,
      signedUrl: await signedUrlFor(asset.storage_path),
    }, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    const existing = await readCommitted();
    if (existing) return await receipt(existing, 200);
    let asset;
    try {
      asset = await insertAsset({
        workspaceId,
        locationId,
        kind,
        filename,
        contentType: file.type,
        bytes: uploadBytes ?? file,
        altText,
        uploadedBy: auth.user.id,
        locale,
        ipHash: ipHashFor(req),
        ...(assetId ? { id: assetId } : {}),
      });
    } catch (error) {
      // A concurrent request may have completed between the lookup and put.
      const committed = await readCommitted();
      if (committed) return await receipt(committed, 200);
      throw error;
    }
    return await receipt(asset, 201);
  } catch (error) {
    const category = error instanceof Error && error.message === "asset_storage_upload_failed" ? "asset_storage_upload_failed" : "asset_insert_failed";
    console.error("[api/workspaces/assets] upload failed", { category });
    return bad("unavailable", 503);
  }
}
