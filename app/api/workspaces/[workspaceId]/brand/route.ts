import { NextResponse } from "next/server";
import { authorizeWorkspaceRequest } from "@/lib/auth";
import { authorizationOrUnavailable } from "@/lib/security/authorization-boundary";
import { DEFAULT_LOCALE, isLocale } from "@/lib/locale";
import { enforceRateLimit, rateLimitedResponse } from "@/lib/security/rate-limit";
import { ipHashFor } from "@/lib/workspace/audit";
import { getBrand, mergeBrandFacts, parseBrandBody, parseFactsPatch, putBrand } from "@/lib/workspace/brand";

/**
 * GET  /api/workspaces/[workspaceId]/brand → { brand }            any accepted member
 * PUT  /api/workspaces/[workspaceId]/brand { voice, approved_claims, prohibited_terms, languages, facts } → { brand }
 *      owner only (CLAUDE.md §3.9 brand settings); audit `brand.updated` (§3.11).
 * PATCH /api/workspaces/[workspaceId]/brand { facts } → { brand }
 *      owner only; adds or updates facts and keeps the rest of the profile
 *      (owner-journey QA F-04: save a task's answers to the shop profile).
 *      409 brand_profile_unset until the profile has been saved once.
 */
const WORKSPACE_ID_RE = /^[0-9a-f-]{36}$/i;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function GET(_req: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    return NextResponse.json({ error: "workspaceId is invalid" }, { status: 400 });
  }
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }));
  if (!auth) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });
  try {
    const brand = await getBrand(workspaceId);
    return NextResponse.json({ brand });
  } catch {
    console.error("[api/workspaces/brand] lookup failed", { category: "brand_lookup_failed" });
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  }
}

export async function PUT(req: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    return NextResponse.json({ error: "workspaceId is invalid" }, { status: 400 });
  }

  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "owner" }));
  if (!auth) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });

  const decision = await enforceRateLimit({ req, scope: "brand_update", identifiers: [auth.user.id], failClosed: true });
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseBrandBody(raw);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const expectedRevisionId=(raw as {expectedRevisionId?:unknown}).expectedRevisionId ?? null;
  if(expectedRevisionId!==null && (typeof expectedRevisionId!=='string' || !WORKSPACE_ID_RE.test(expectedRevisionId)))return NextResponse.json({error:'invalid_revision'}, {status:400,headers:HEADERS});

  const bodyLocale = raw && typeof raw === "object" ? (raw as { locale?: unknown }).locale : undefined;
  const candidate = typeof bodyLocale === "string" ? bodyLocale : req.headers.get("x-sme-locale") ?? "";
  const locale = isLocale(candidate) ? candidate : DEFAULT_LOCALE;

  try {
    const brand = await putBrand({ workspaceId, actorId: auth.user.id, brand: parsed.brand, expectedRevisionId,locale, ipHash: ipHashFor(req) });
    return NextResponse.json({ brand });
  } catch (error) {
    if(error instanceof Error && error.message==='brand_revision_conflict')return NextResponse.json({error:'brand_revision_conflict'}, {status:409,headers:HEADERS});
    if(error instanceof Error && error.message==='brand_revision_forbidden')return NextResponse.json({error:'forbidden'}, {status:403,headers:HEADERS});
    console.error("[api/workspaces/brand] save failed", { category: "brand_save_failed" });
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params;
  if (!WORKSPACE_ID_RE.test(workspaceId)) {
    return NextResponse.json({ error: "workspaceId is invalid" }, { status: 400 });
  }
  const auth = await authorizationOrUnavailable(() => authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "owner" }));
  if (!auth) return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  if (!auth.ok) return NextResponse.json({ error: auth.code }, { status: auth.status });

  const decision = await enforceRateLimit({ req, scope: "brand_update", identifiers: [auth.user.id], failClosed: true });
  if (!decision.allowed) return rateLimitedResponse(decision.retryAfterSeconds);

  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseFactsPatch(raw);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const bodyLocale = raw && typeof raw === "object" ? (raw as { locale?: unknown }).locale : undefined;
  const candidate = typeof bodyLocale === "string" ? bodyLocale : req.headers.get("x-sme-locale") ?? "";
  const locale = isLocale(candidate) ? candidate : DEFAULT_LOCALE;

  try {
    const brand = await mergeBrandFacts({ workspaceId, actorId: auth.user.id, facts: parsed.facts, locale, ipHash: ipHashFor(req) });
    return NextResponse.json({ brand });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message === "brand_profile_unset" || message === "brand_facts_full" || message === "brand_revision_conflict") {
      return NextResponse.json({ error: message }, { status: 409, headers: HEADERS });
    }
    if (message === "brand_revision_forbidden") return NextResponse.json({ error: "forbidden" }, { status: 403, headers: HEADERS });
    console.error("[api/workspaces/brand] facts save failed", { category: "brand_save_failed" });
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: HEADERS });
  }
}
