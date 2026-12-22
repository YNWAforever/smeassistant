import { inLocationScope } from "@/lib/auth";
import type { McpLocale } from "@/lib/repositories/mcp";
import { loadWorkspaceContext, type LocationSummary, type WorkspaceContext } from "@/lib/workspace/queries";

import type { McpAuth } from "./authorize";
import { mcpAppOrigin } from "./origin";

export type McpAuthOk = Extract<McpAuth, { ok: true }>;
export type McpToolInput = { location?: string; language?: McpLocale };

export type McpToolScope = { ok: true; ctx: WorkspaceContext; location: LocationSummary; locale: McpLocale };

const LOCALES: readonly McpLocale[] = ["en", "zh-HK", "zh-TW"];

/**
 * Default location (plan "Decisions"): a manager with a location scope gets the first scoped
 * location in `ctx.locations` order; everyone else gets the primary location.
 */
function defaultLocation(ctx: WorkspaceContext): LocationSummary | null {
  const { membership } = ctx;
  if (membership.role === "manager" && membership.locationScope) {
    return ctx.locations.find((location) => membership.locationScope!.includes(location.id)) ?? null;
  }
  return ctx.locations.find((location) => location.isPrimary) ?? ctx.locations[0] ?? null;
}

/**
 * The workspace, location and language one tool call reads. Only the connection's own workspace is
 * loaded, so a slug from another workspace is simply not found; it and a manager's out-of-scope
 * location both fail closed as `location_not_in_scope`, with no data.
 */
export async function resolveToolScope(
  auth: McpAuthOk,
  input: McpToolInput,
): Promise<McpToolScope | { ok: false; code: "location_not_in_scope" }> {
  const ctx = await loadWorkspaceContext(auth.membership);
  const locale = input.language && LOCALES.includes(input.language) ? input.language : auth.locale;
  const location = input.location === undefined
    ? defaultLocation(ctx)
    : ctx.locations.find((candidate) => candidate.slug === input.location) ?? null;
  if (!location || !inLocationScope(ctx.membership, location.id)) return { ok: false, code: "location_not_in_scope" };
  return { ok: true, ctx, location, locale };
}

/** Absolute Kinnso links for one location: `${origin}/${locale}/owner/${workspace}/${path}?location=${slug}`. */
export type McpLinker = { owner: (path: string) => string; startScan: () => string };

export function mcpLinker(origin: string, scope: McpToolScope): McpLinker {
  const base = `${origin}/${scope.locale}/owner/${encodeURIComponent(scope.ctx.workspace.slug)}`;
  const location = encodeURIComponent(scope.location.slug);
  return {
    owner: (path) => `${base}${path ? `/${path}` : ""}?location=${location}`,
    startScan: () => `${origin}/${scope.locale}/scan`,
  };
}

/** Shared prologue: origin (fail closed when unset), then scope. */
export async function toolPrologue(
  auth: McpAuthOk,
  input: McpToolInput,
): Promise<{ ok: true; scope: McpToolScope; links: McpLinker } | { ok: false; error: string }> {
  const origin = mcpAppOrigin();
  if (!origin) return { ok: false, error: "app_origin_unset" };
  const scope = await resolveToolScope(auth, input);
  if (!scope.ok) return { ok: false, error: scope.code };
  return { ok: true, scope, links: mcpLinker(origin, scope) };
}
