import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import {authorizationOrUnavailable} from '@/lib/security/authorization-boundary';
import { isLocale } from "@/lib/locale";
import { MAX_ASSET_ALT_TEXT_LENGTH } from "@/lib/workspace/asset-upload-policy";
import { completionId } from "@/lib/workspace/completion-id";
import { canEditAssetAtLocation, getAsset, updateAssetRights } from "@/lib/workspace/assets";
import { ipHashFor } from "@/lib/workspace/audit";

/**
 * PATCH /api/workspaces/[workspaceId]/assets/[assetId]
 *   { rights_status: 'approved'|'rejected', alt_text?, locale?, decision_key? } → 200
 *   Owner / manager-in-scope for the asset's location (§3.9). The rights update
 *   and audit event commit together. An unchanged keyed retry reads the saved
 *   state. If a later decision changed that state, the retry returns 409.
 *   A `social_post` run only accepts assets whose rights are `approved`.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const bodySchema = z.object({
  rights_status: z.enum(["approved", "rejected"]),
  alt_text: z.string().trim().max(MAX_ASSET_ALT_TEXT_LENGTH).nullable().optional(),
  locale: z.string().optional(),
  decision_key: z.string().regex(UUID).optional(),
});

function bad(error: string, status = 400): Response {
  return NextResponse.json({ error }, { status,headers:{'Cache-Control':'no-store'} });
}

export async function PATCH(req: Request, context: { params: Promise<{ workspaceId: string; assetId: string }> }) {
  const { workspaceId, assetId } = await context.params;
  if (!UUID.test(workspaceId) || !UUID.test(assetId)) return bad("not_found", 404);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return bad("invalid_json");
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return bad("invalid_body");
  const body = parsed.data;
  const locale = body.locale && isLocale(body.locale) ? body.locale : null;

  // Membership first (401/404), then the asset's own location for the scope check.
  const member = await authorizationOrUnavailable(()=>authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "manager" }));
  if(!member)return bad('unavailable',503);
  if (!member.ok) return bad(member.code, member.status);

  try {
    const asset = await getAsset(workspaceId, assetId);
    if (!asset) return bad("not_found", 404);
    if (!canEditAssetAtLocation(member.membership, asset.location_id)) return bad("forbidden", 403);
    if (asset.location_id) {
      const locationId=asset.location_id;
      const scoped = await authorizationOrUnavailable(()=>authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "manager", locationId }));
      if(!scoped)return bad('unavailable',503);
      if (!scoped.ok) return bad(scoped.code, scoped.status);
    }
    const idempotencyKey = body.decision_key && completionId(
      "asset.rights_confirmed", asset.workspace_id, asset.id, asset.location_id ?? "", member.user.id,
      body.decision_key.toLowerCase(), body.rights_status, JSON.stringify({ altText: body.alt_text, locale }),
    );
    const updated = await updateAssetRights({
      workspaceId,
      assetId,
      locationId: asset.location_id,
      rightsStatus: body.rights_status,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      ...(body.alt_text !== undefined ? { altText: body.alt_text } : {}),
      actorId: member.user.id,
      locale,
      ipHash: ipHashFor(req),
    });
    if (!updated) return bad("not_found", 404);
    if (idempotencyKey && (updated.rights_status !== body.rights_status ||
      (body.alt_text !== undefined && updated.alt_text !== body.alt_text))) {
      return bad("rights_decision_superseded", 409);
    }
    return NextResponse.json({ ok: true, rights_status: updated.rights_status, rights_confirmed_at: updated.rights_confirmed_at },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if(error instanceof TypeError)throw error;
    console.error("[api/workspaces/assets] rights update failed", { category: "asset_rights_update_failed" });
    return bad("unavailable", 503);
  }
}
