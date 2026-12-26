import { string as stringSchema } from "zod";
import type { ApplicationRepository } from "@/lib/repositories/applications";

export type ApplicationSource = "owner_asserted" | "verified";
export type AttributionBasis = ApplicationSource | "exported" | "legacy_owner_asserted" | "legacy_verified";

interface ApplicationScope {
  workspace_id: string;
  location_id: string | null;
  action_id: string;
}

export interface ApplicationRecord extends ApplicationScope {
  id: string;
  output_version_id: string | null;
  source: ApplicationSource;
  asserted_at: string;
  retracted_at: string | null;
}

export interface ApplicationVersion extends ApplicationScope {
  id: string;
  approval_state: string;
  approved_at: string | null;
  first_exported_at: string | null;
  first_published_at: string | null;
  verified_at: string | null;
}

export interface StrongestBasisOptions extends ApplicationScope {
  versions: readonly ApplicationVersion[];
  baseObservedAtMs: number;
  headStartedAtMs: number;
  headObservedAtMs: number;
}

const instant = stringSchema().datetime({ offset: true });

export function applicationTime(value: string | null | undefined): number {
  if (typeof value !== "string") return Number.NaN;
  const normalized = value.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  return instant.safeParse(normalized).success ? Date.parse(normalized) : Number.NaN;
}

export function strongestBasis(
  applications: readonly ApplicationRecord[],
  options: StrongestBasisOptions,
): ApplicationSource | null {
  const { baseObservedAtMs, headStartedAtMs, headObservedAtMs } = options;
  if (!options.location_id || !options.workspace_id || !options.action_id ||
    ![baseObservedAtMs, headStartedAtMs, headObservedAtMs].every(Number.isFinite) ||
    baseObservedAtMs >= headStartedAtMs || headStartedAtMs > headObservedAtMs) return null;

  const matches = (row: ApplicationScope) => row.workspace_id === options.workspace_id &&
    row.location_id === options.location_id && row.action_id === options.action_id;
  const inWindow = (at: number) => baseObservedAtMs < at && at < headStartedAtMs;
  const approvals = new Map<string, number>();
  for (const version of options.versions) {
    if (!version.id || !matches(version) || !["approved", "superseded"].includes(version.approval_state)) continue;
    const approved = applicationTime(version.approved_at);
    if (!Number.isFinite(approved)) continue;
    approvals.set(version.id, approved);
    const published = applicationTime(version.first_published_at);
    const verified = applicationTime(version.verified_at);
    if (approved <= published && published <= verified && inWindow(verified)) return "verified";
  }

  let owner = false;
  for (const row of applications) {
    if (!matches(row) || row.retracted_at !== null || !row.output_version_id) continue;
    const approved = approvals.get(row.output_version_id);
    const at = applicationTime(row.asserted_at);
    if (approved === undefined || approved > at || !inWindow(at)) continue;
    if (row.source === "verified") return "verified";
    if (row.source === "owner_asserted") owner = true;
  }
  return owner ? "owner_asserted" : null;
}

export interface RecordApplicationInput {
  workspaceId: string;
  actionId: string;
  source: ApplicationSource;
  outputVersionId?: string | null;
  assertedBy?: string | null;
  note?: string | null;
  evidence?: Record<string, unknown> | null;
}

export async function recordApplication(
  repo: ApplicationRepository,
  input: RecordApplicationInput,
): Promise<{ id: string } | null> {
  return repo.insert({
    workspace_id: input.workspaceId,
    action_id: input.actionId,
    output_version_id: input.outputVersionId ?? null,
    source: input.source,
    asserted_by: input.assertedBy ?? null,
    note: input.note ?? null,
    evidence: input.evidence ?? null,
  });
}
