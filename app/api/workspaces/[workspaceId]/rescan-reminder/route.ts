import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { rescanReminder } from "@/lib/repositories/rescan-reminders";
import { matchesExpectedActor } from "@/lib/workspace/expected-actor";

type Context = { params: Promise<{ workspaceId: string }> };
const id = z.string().uuid();
const update = z.object({ locationId: id, enabled: z.boolean(), expectedRevision: z.number().int().nonnegative().safe() }).strict();
const invalid = () => NextResponse.json({ error: "invalid_request" }, { status: 400 });

async function handle(request: Request, context: Context, locationId: string, change?: { enabled: boolean; expectedRevision: number }) {
  const { workspaceId } = await context.params;
  if (!id.safeParse(workspaceId).success || !id.safeParse(locationId).success) return invalid();
  const auth = await authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "manager", locationId });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });
  if (!matchesExpectedActor(request, auth.user.id)) return NextResponse.json({ error: "revision_conflict" }, { status: 409 });
  try {
    const result = await rescanReminder({ workspaceId, locationId, userId: auth.user.id }, change);
    if (!result.ok) return NextResponse.json({ error: result.reason }, {
      status: result.reason === "forbidden" || result.reason === "tier_required" ? 403
        : result.reason === "no_finished_scan" ? 404 : 409,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}

export function GET(request: Request, context: Context) {
  return handle(request, context, new URL(request.url).searchParams.get("locationId") ?? "");
}

export async function PUT(request: Request, context: Context) {
  const parsed = update.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalid();
  const { locationId, enabled, expectedRevision } = parsed.data;
  return handle(request, context, locationId, { enabled, expectedRevision });
}
