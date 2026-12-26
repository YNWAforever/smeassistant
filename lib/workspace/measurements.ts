import type { MeasurementRepository } from "@/lib/repositories/measurements";
import { applicationTime, strongestBasis, type ApplicationSource } from "@/lib/workspace/applications";
import type { MetricKey } from "@/lib/workspace/metrics";
import type { ScanDiffRow, SnapshotRecord } from "@/lib/workspace/snapshots";
import { TEMPLATES, type TemplateKey } from "@/lib/workspace/templates";

export const TEMPLATE_METRIC = Object.fromEntries(
  TEMPLATES.filter((t) => t.measurement).map((t) => [t.key, t.measurement]),
) as Partial<Record<TemplateKey, MetricKey>>;

export type MeasurementFactType = "Observed" | "Attributed" | "Unknown";

export interface MeasurementInsert {
  workspace_id: string;
  action_id: string;
  before_snapshot_id: string;
  after_snapshot_id: string;
  metric_key: MetricKey;
  before_value: number | null;
  after_value: number | null;
  delta: number | null;
  fact_type: MeasurementFactType;
  /** Which signal earned `Attributed`; null when nothing is attributed. Written once, never recomputed. */
  attribution_basis: ApplicationSource | null;
  window_days: number | null;
}

export interface RecordMeasurementsInput {
  headSnapshot: SnapshotRecord;
  diff: ScanDiffRow | null;
  now?: Date;
}

export interface RecordMeasurementsOutcome {
  /** false when the pair is not comparable or the base snapshot is missing. */
  comparable: boolean;
  recorded: number;
  skipped: number;
}

/** Actions that can still be measured: open ones and completed ones (dismissed/expired never). */
const MEASURABLE_STATES = ["recommended", "needs_input", "ready", "in_progress", "completed"] as const;

export interface MeasurableActionRow {
  id: string;
  workspace_id: string;
  template_key: string;
  location_id: string | null;
  action_state: string;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function metricValue(snapshot: SnapshotRecord, key: MetricKey, intersection: readonly string[]): number | null {
  const [module] = key.split(".");
  const source = module === "gbp" ? "google_business" : module === "ig" ? "instagram" : module === "website" ? "website" : null;
  if (!source || snapshot.moduleStates[source]?.status !== "measured") return null;
  if (module !== "website" && !intersection.includes(module)) return null;
  const value = snapshot.metrics[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function windowDaysBetween(baseObservedAt: string, headObservedAt: string): number | null {
  const ms = applicationTime(headObservedAt) - applicationTime(baseObservedAt);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 86_400_000) : null;
}

/** Pure: the row for one action, or null when the template has no metric. */
export function buildMeasurement(input: {
  action: MeasurableActionRow;
  base: SnapshotRecord;
  head: SnapshotRecord;
  intersectionModules: readonly string[];
  basis: ApplicationSource | null;
}): MeasurementInsert | null {
  const metricKey = TEMPLATE_METRIC[input.action.template_key as TemplateKey];
  if (typeof metricKey !== "string" || !input.head.workspaceId || !input.head.locationId ||
    input.action.workspace_id !== input.head.workspaceId || input.action.location_id !== input.head.locationId) return null;
  const before = metricValue(input.base, metricKey, input.intersectionModules);
  const after = metricValue(input.head, metricKey, input.intersectionModules);
  const known = before !== null && after !== null;
  const basis = known && (input.basis === "verified" || input.basis === "owner_asserted") ? input.basis : null;
  return {
    workspace_id: input.head.workspaceId,
    action_id: input.action.id,
    before_snapshot_id: input.base.id,
    after_snapshot_id: input.head.id,
    metric_key: metricKey,
    before_value: before,
    after_value: after,
    delta: known ? round1(after - before) : null,
    fact_type: !known ? "Unknown" : basis ? "Attributed" : "Observed",
    attribution_basis: basis,
    window_days: windowDaysBetween(input.base.observedAt, input.head.observedAt),
  };
}

export async function recordMeasurements(repo: MeasurementRepository, input: RecordMeasurementsInput): Promise<RecordMeasurementsOutcome> {
  const head = input.headSnapshot;
  const now = input.now ?? new Date();
  const diff = input.diff;
  const incompatible = { comparable: false, recorded: 0, skipped: 0 };
  if (!diff?.comparable || !head.comparableTo || !head.workspaceId || !head.locationId ||
    head.diffId !== diff.id || head.jobId !== diff.head_job_id || !head.scoringVersion?.trim()) return incompatible;
  const base = await repo.base(head, diff);
  if (!base || base.id !== head.comparableTo || base.jobId !== diff.base_job_id || base.jobId === head.jobId ||
    base.workspaceId !== head.workspaceId || base.locationId !== head.locationId ||
    base.market !== head.market || base.scoringVersion !== head.scoringVersion) return incompatible;
  const actionRows = await repo.actions(head, [...MEASURABLE_STATES]);
  const actions = actionRows.filter((row) => row.workspace_id === head.workspaceId && row.location_id === head.locationId &&
    typeof TEMPLATE_METRIC[row.template_key as TemplateKey] === "string");
  if (!actions.length) return { comparable: true, recorded: 0, skipped: 0 };
  const ids = actions.map((row) => row.id);

  const headJob = await repo.headJob(head);
  const window = {
    baseObservedAtMs: applicationTime(base.observedAt),
    headStartedAtMs: applicationTime(headJob?.created_at),
    headObservedAtMs: applicationTime(head.observedAt),
  };
  const existing = await repo.existing(head, ids);
  const alreadyMeasured = new Set(existing.map((row) => row.action_id));
  const versions = Map.groupBy(await repo.exports(head, ids), (row) => row.action_id);
  const applications = Map.groupBy(await repo.applications(head, ids), (row) => row.action_id);
  const entered = new Set<string>();
  const inserts: MeasurementInsert[] = [];
  let skipped = 0;
  for (const action of actions) {
    const basis = strongestBasis(applications.get(action.id) ?? [], {
      ...window,
      workspace_id: head.workspaceId,
      location_id: head.locationId,
      action_id: action.id,
      versions: versions.get(action.id) ?? [],
    });
    if (basis || action.action_state === "completed") entered.add(action.id);
    if (alreadyMeasured.has(action.id)) {
      skipped += 1;
      continue;
    }
    const row = buildMeasurement({ action, base, head, basis, intersectionModules: diff.intersection_modules });
    if (row) inserts.push(row);
  }
  let recorded = 0;
  if (inserts.length) {
    recorded = await repo.insert(inserts, head);
  }

  // Repair the second half after an earlier process persisted measurements but
  // failed before updating action state. Preserve the saved fact classification.
  const allMeasurements = recorded === inserts.length ? [...existing, ...inserts] : await repo.existing(head, ids);

  // Historical measurements remain immutable evidence. Their replay must not
  // overwrite the mutable state derived from a newer same-location scan.
  const latest = await repo.latest(head);
  if (!latest) throw new Error("measurement latest snapshot lookup failed");
  if (latest.id !== head.id) return { comparable: true, recorded, skipped };

  const nowIso = now.toISOString();

  const measured = allMeasurements.filter((row) => row.fact_type !== "Unknown" && entered.has(row.action_id)).map((row) => row.action_id);
  const insufficient = allMeasurements.filter((row) => row.fact_type === "Unknown" && entered.has(row.action_id)).map((row) => row.action_id);
  if (measured.length) {
    await repo.updateState(head, measured, "measured", nowIso);
  }
  if (insufficient.length) {
    await repo.updateState(head, insufficient, "insufficient_coverage", nowIso);
  }
  return { comparable: true, recorded, skipped };
}
