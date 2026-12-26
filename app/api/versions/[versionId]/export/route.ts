import { workspaceReadRepository } from "@/lib/repositories/workspace-read";
import { artifactRepository } from "@/lib/repositories/artifacts";
import { readExportReceipt } from "@/lib/repositories/export-receipt";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { matchesExpectedActor } from "@/lib/workspace/expected-actor";
import { resolveActionRunContext, RunError } from "@/lib/workspace/runs";
import {
  authorizeVersionMutation,
  json,
  readJson,
  UUID_RE,
  localeFrom,
} from "@/app/api/actions/_shared/mutation";
import {
  sendAllowanceNotice,
  sendDeliveryNotices,
} from "@/lib/workspace/delivery-notices";
import { getUsage, type Usage } from "@/lib/workspace/usage";
import { exportVersion, VersionError } from "@/lib/workspace/versions";

/**
 * POST /api/versions/[versionId]/export { mode:'export'|'copy', idempotency_key }
 * → 200 { deliveryId, counted, usage } | 409 not_approved | allowance_exceeded.
 * The RPC counts the first delivery of a version exactly once against the
 * period allowance (guardrails 6–7); the same idempotency key returns the
 * existing delivery with counted:false so a retry never double counts.
 */
const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{16,64}$/;

function exportError(error: unknown) {
  if (error instanceof VersionError)
    return json({ error: error.code }, error.code === "version_not_found" ? 404 : 409);
  if (error instanceof RunError)
    return json({ error: error.code }, error.code === "forbidden" ? 403 : 404);
  return json({ error: "unavailable" }, 503);
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ versionId: string }> },
) {
  const { versionId } = await params;
  const mode = new URL(req.url).searchParams.get("mode");
  const key = req.headers.get("x-sme-export-key");
  if (!UUID_RE.test(versionId) || (mode !== "copy" && mode !== "export") ||
      (key !== null && !IDEMPOTENCY_RE.test(key))) return json({ error: "invalid_request" }, 400);
  try {
    const repository = artifactRepository();
    const scope = await repository.versionScope(versionId);
    if (!scope) return json({ error: "not_found" }, 404);
    const auth = await authorizeWorkspaceRequest(
      { id: scope.workspaceId },
      { minRole: "manager", locationId: scope.locationId ?? undefined },
    );
    if (!auth.ok) return json({ error: auth.code }, auth.status);
    if (!matchesExpectedActor(req, auth.user.id, scope.campaign)) return json({ error: "actor_changed" }, 403);
    const expected = req.headers.get("x-sme-expected-workspace");
    if (expected !== null && expected !== scope.workspaceId) return json({ error: "forbidden" }, 403);
    await resolveActionRunContext(repository, scope.actionId, auth.membership, auth.user.id);
    const receipt = await readExportReceipt(scope, auth.user.id, mode, key);
    return json({ versionId: scope.versionId, mode, receipt });
  } catch (error) {
    return exportError(error);
  }
}

export async function POST(
  req: Request,
  { params }: { params: Promise<{ versionId: string }> },
) {
  const { versionId } = await params;
  const auth = await authorizeVersionMutation(
    req,
    versionId,
    "action_mutation",
  );
  if (!auth.ok) return auth.response;
  const expected = req.headers.get("x-sme-expected-workspace");
  if (expected !== null && expected !== auth.scope.workspaceId) return json({ error: "forbidden" }, 403);

  const body = await readJson(req);
  const mode =
    body?.mode === "export" || body?.mode === "copy" ? body.mode : null;
  if (!mode) return json({ error: "mode must be export or copy" }, 400);
  const idempotencyKey =
    typeof body?.idempotency_key === "string" &&
    IDEMPOTENCY_RE.test(body.idempotency_key)
      ? body.idempotency_key
      : null;
  if (!idempotencyKey)
    return json({ error: "idempotency_key is invalid" }, 400);

  try {
    const delivery = await exportVersion(auth.repository, {
      versionId,
      actorId: auth.user.id,
      mode,
      idempotencyKey,
    });
    const { workspaceId, locationId, actionId } = auth.scope;
    if (delivery.versionId !== auth.scope.versionId || !delivery.deliveryId) return json({ error: "unavailable" }, 503);
    let usage: Usage | null = null;
    try {
      const workspace = await auth.repository.assistantWorkspace(workspaceId);
      if (workspace) usage = await getUsage(
        workspaceReadRepository(), workspaceId, workspace.timezone || "Asia/Hong_Kong",
        workspace.tier === "paid" ? "paid" : "lite",
      );
    } catch {
      usage = null;
    }
    if (delivery.receiptCounted) {
      const locations = locationId ? await auth.repository.assistantLocations(workspaceId).catch(() => []) : [];
      await sendDeliveryNotices({
        workspaceId, actionId, versionId: delivery.versionId,
        location: locationId ? locations.find(row => row.id === locationId)?.slug ?? null : "all",
        kind: mode,
        usage,
        locale: localeFrom(req, body) as "en" | "zh-HK" | "zh-TW",
      });
    } else if (usage) {
      await sendAllowanceNotice({ workspaceId, usage });
    }
    return json({
      versionId: delivery.versionId,
      mode,
      deliveryId: delivery.deliveryId,
      counted: delivery.counted,
      receiptCounted: delivery.receiptCounted,
      usage: usage ? {
        period: usage.period,
        approved_deliveries: usage.approvedDeliveries,
        allowance: usage.allowance,
      } : null,
      ...(!usage && { usagePending: true }),
    });
  } catch (error) {
    return exportError(error);
  }
}
