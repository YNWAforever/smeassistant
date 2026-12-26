import { NextResponse } from "next/server";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { workspaceProfileRepository } from "@/lib/repositories/workspace-profile";
import { isLocale } from "@/lib/locale";
import { normalizeInstagramHandle } from "@/lib/scanner/ig-search/handle";
import { ScanInputConflict } from "@/lib/workspace/location-instagram";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  if (!UUID_RE.test(workspaceId)) {
    return NextResponse.json({ error: "workspaceId is invalid" }, { status: 400 });
  }

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const { locationId, expectedRevision } = body;
  if (typeof locationId !== "string" || !UUID_RE.test(locationId) ||
      typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > 2147483647) {
    return NextResponse.json({ error: "invalid_branch_input" }, { status: 400 });
  }

  const auth = await authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "owner", locationId });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });
  const handle = typeof body.handle === "string" ? normalizeInstagramHandle(body.handle) : null;
  if (body.handle !== null && !handle) {
    return NextResponse.json({ error: "handle is invalid" }, { status: 400 });
  }
  try {
    const result = await workspaceProfileRepository().setInstagramHandle({
      workspaceId, locationId, expectedRevision, actorId: auth.user.id, handle,
      locale: typeof body.locale === "string" && isLocale(body.locale) ? body.locale : null,
    });
    if (!result) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    return NextResponse.json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof ScanInputConflict) return NextResponse.json({ error: "scan_input_conflict" }, { status: 409 });
    return NextResponse.json({ error: "unavailable" }, { status: 500 });
  }
}
