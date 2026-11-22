import type { PoolClient } from "pg";
import { REPORT_TIMEZONE, type ReportWeek } from "./week";

/**
 * Owner pilot cohort report. The gate is deliberately narrow and explicit:
 * the first 100 matured Hong Kong owners who were independently onboarded and
 * whose ownership was verified by OAuth or staff assignment. Withdrawn owners
 * and non-activators stay in that fixed denominator.
 *
 * A qualifying delivery is a counted delivery of an approved output version.
 * The success gate requires two of them: a first known owner-role completion,
 * then a second completion on a different action at least 7 elapsed days later
 * and before the 30-day enrolment window closes. Attribution comes only from
 * the immutable owner_pilot_actor_evidence rows written when the delivery was
 * inserted. The owner's current workspace membership is never used to
 * retroactively qualify an old delivery, so role loss after the delivery (or a
 * role change before a later owner delivery) does not rewrite history.
 *
 * Rows without evidence are excluded from successes and reported separately as
 * unknown history; they are never assumed to be owner completions.
 */
export const PILOT_MATURITY_DAYS = 30;
export const PILOT_LATER_TASK_MIN_DAYS = 7;
export const PILOT_GATE_LIMIT = 100;
export const PILOT_GATE_TARGET = 40;
export const PILOT_GATE_LABEL = "first 100 matured HK independently onboarded owners";
export const PILOT_GATE_OWNERSHIP = ["oauth_verified", "staff_assigned"] as const;

export type PilotRoleEvidence = "owner" | "not_owner" | "unknown" | null;
export type PilotDimensionKey = "acquisitionSource" | "onboardingHelp" | "ownershipClaim" | "contactChannel" | "experimentOrder" | "emailArm";

export interface PilotOwnerRow {
  owner_code: string;
  market: "hk" | "tw";
  status: "active" | "withdrawn";
  enrolled_at: string;
  acquisition_source: string;
  onboarding_help: string;
  ownership_claim: string;
  contact_channel: string;
  experiment_order: string;
  /** Phase 21. Absent on a database without 0029, or on an older fixture. */
  email_arm?: string;
  gate_rank: number | null;
  first_completion_at: string | null;
  second_completion_at: string | null;
  known_owner_completion_count: number;
  other_role_completion_count: number;
  unknown_qualifying_delivery_count: number;
  /** Phase 21 photo round trip, read from assets and action_runs rather than evidence triggers. */
  photo_uploaded?: boolean;
  photo_approved?: boolean;
  photo_caption_run?: boolean;
}

export interface PilotOwner {
  ownerCode: string;
  market: "hk" | "tw";
  status: "active" | "withdrawn";
  enrolledAt: string;
  matured30d: boolean;
  acquisitionSource: string;
  onboardingHelp: string;
  ownershipClaim: string;
  contactChannel: string;
  experimentOrder: string;
  /** "not_run" for every enrolment outside the weekly-email experiment. */
  emailArm: string;
  gateSelected: boolean;
  gateRank: number | null;
  firstCompletionAt: string | null;
  secondCompletionAt: string | null;
  knownOwnerCompletionCount: number;
  otherRoleCompletionCount: number;
  unknownQualifyingDeliveryCount: number;
  twoQualifyingDeliveries: boolean;
  photoUploaded: boolean;
  photoRightsApproved: boolean;
  photoCaptionRun: boolean;
}

export interface PilotSplit {
  enrolled: number;
  firstCompletionOwner: number;
  twoQualifyingDeliveries: number;
  unknownHistory: number;
}

export interface PilotReport {
  cohort: string;
  asOf: string;
  timezone: typeof REPORT_TIMEZONE;
  week: { label: string; start: string; end: string };
  gate: {
    definition: string;
    limit: number;
    target: number;
    decision: "pending" | "met" | "missed";
    eligibleBeforeLimit: number;
    selected: number;
    denominator: number;
    numerator: number;
    rate: number | null;
    exclusions: { notHk: number; assistedOrUnknown: number; notMatured: number; outsideFirst100: number };
    missingHistory: number;
  };
  rollup: {
    enrolled: number;
    matured30d: number;
    activeMatured: number;
    withdrawnMatured: number;
    firstCompletionOwner: number;
    twoQualifyingDeliveries: number;
    noQualifyingCompletion: number;
    unknownHistoryOwners: number;
    otherRoleOnly: number;
  };
  enrollment: {
    total: number;
    active: number;
    withdrawn: number;
    matured30d: number;
    notYetMatured: number;
    byMarket: Array<{ key: string; total: number; active: number; matured30d: number }>;
  };
  /**
   * Phase 21 email experiment, read from `mail_outbox` rather than inferred:
   * how many owners in each arm opted in, and how many weekly messages were
   * actually sent or held. Outcomes stay in `dimensions.emailArm`; this block
   * only answers "did the mail go out, and to which arm".
   */
  emailExperiment?: Array<{ arm: string; owners: number; optedIn: number; sent: number; held: number }>;
  owners: PilotOwner[];
  /**
   * Phase 21 photo round trip, counted on the owners' own actions. This is the
   * only place the report reads `assets` and `action_runs`: a photo upload and a
   * caption run are not pilot evidence events, so they are measured directly
   * rather than inferred from a delivery.
   */
  photoRoundTrip: {
    uploaded: number;
    rightsApproved: number;
    captionWithPhoto: number;
    /** Owners who used a photo in a caption and then delivered anything counted. */
    captionThenDelivery: number;
  };
  dimensions: Array<{
    key: PilotDimensionKey;
    label: string;
    values: Array<{ key: string } & PilotSplit>;
  }>;
  limitations: readonly string[];
}

export const PILOT_LIMITATIONS = [
  "Role-at-time evidence starts with migration 0028. Qualifying deliveries without an evidence row are excluded from successes and counted as unknown history, never inferred from the current member role.",
  "The gate is the first 100 matured Hong Kong owners with onboarding_help='none' and ownership_claim in oauth_verified/staff_assigned. Assisted, unknown-claim and non-HK owners do not enter its denominator.",
  "The gate denominator is fixed: withdrawn owners and non-activators stay in it. They are never removed to raise the rate.",
  "A gate success needs two qualifying deliveries by the owner: a first owner-role completion and a second completion on a different action at least 7 elapsed days after the first, before the 30-day enrolment window closes and no later than the as-of instant.",
  "A later owner-role delivery remains qualifying after a later role loss because evidence is read at delivery time; an earlier manager or unknown delivery does not block a later first owner completion.",
  "The roll-up outside the gate is descriptive. It includes assisted, withdrawn and non-HK owners and is not a substitute for the fixed gate denominator.",
  "Only verified oauth_verified or staff_assigned ownership methods enter the gate; contact_preference, email_consent and unknown are roll-up-only. The operator attests the declared method and the import CLI checks a live accepted owner membership in the enrolment market.",
  "The photo round trip counts an owner's own asset upload, rights approval and photo-backed caption run. It does not claim the Fimmick generation happened or that its output was used, and it never treats an upload as an approved Kinnso delivery.",
  "Weekly-email arms are analysed by original assignment. Sends, holds and opens are message-level facts and stay out of this report; the decision variable is delivered work. Message engagement would need its own instrumentation.",
] as const;

const DIMENSIONS: Array<{ key: PilotDimensionKey; label: string }> = [
  { key: "acquisitionSource", label: "Acquisition" },
  { key: "onboardingHelp", label: "Onboarding help" },
  { key: "ownershipClaim", label: "Ownership claim" },
  { key: "contactChannel", label: "Contact channel" },
  { key: "experimentOrder", label: "Experiment order" },
  { key: "emailArm", label: "Email arm" },
];

const DIMENSION_VALUES: Record<PilotDimensionKey, readonly string[]> = {
  acquisitionSource: ["direct", "partner", "unknown"],
  onboardingHelp: ["none", "operator", "unknown"],
  ownershipClaim: ["oauth_verified", "staff_assigned", "contact_preference", "email_consent", "unknown"],
  contactChannel: ["whatsapp", "line", "phone", "email", "in_person", "unknown"],
  experimentOrder: ["ordinary_first", "guided_first", "not_run", "unknown"],
  emailArm: ["weekly_email", "control", "not_run"],
};

type Client = Pick<PoolClient, "query">;
const count = (value: unknown): number => (typeof value === "number" ? value : Number(value ?? 0));

/**
 * The qualification CTEs use only immutable evidence and delivery facts. No CTE
 * joins workspace_members: an owner may have lost owner role after delivering,
 * and that must not disqualify the delivery that already happened.
 */
export async function collectPilotReport(client: Client, input: { cohort: string; asOf: Date; week: ReportWeek }): Promise<PilotReport> {
  const result = await client.query(`
    WITH enrolled AS (
      SELECT e.*, e.enrolled_at + interval '720 hours' AS window_end
        FROM public.owner_pilot_enrollments e
       WHERE e.cohort = $1
         AND e.enrolled_at <= $2::timestamptz
    ),
    mutually_eligible_gate AS (
      SELECT en.id,
             row_number() OVER (ORDER BY en.enrolled_at, en.id) AS gate_rank
        FROM enrolled en
       WHERE en.market = 'hk'
         AND en.onboarding_help = 'none'
         AND en.ownership_claim IN ('oauth_verified','staff_assigned')
         AND en.enrolled_at + interval '720 hours' <= $2::timestamptz
    ),
    known_completions AS (
      SELECT ev.enrollment_id,
             ev.delivery_id,
             ev.action_id,
             ev.occurred_at,
             row_number() OVER (PARTITION BY ev.enrollment_id ORDER BY ev.occurred_at, ev.id) AS rn
        FROM public.owner_pilot_actor_evidence ev
        JOIN enrolled en ON en.id = ev.enrollment_id
        JOIN public.deliveries d
          ON d.id = ev.delivery_id
         AND d.counted
         AND d.workspace_id = ev.workspace_id
        JOIN public.output_versions v
          ON v.id = d.version_id
         AND v.workspace_id = d.workspace_id
         AND v.approval_state = 'approved'
        JOIN public.workspaces w
          ON w.id = ev.workspace_id
         AND NOT w.is_demo
         AND NOT w.is_internal
       WHERE ev.event = 'completion'
         AND ev.actor_role_at_time = 'owner'
         AND ev.actor_user_id = en.owner_user_id
         AND ev.occurred_at >= en.enrolled_at
         AND ev.occurred_at < en.window_end
         AND ev.occurred_at <= $2::timestamptz
    ),
    first_completion AS (
      SELECT enrollment_id, delivery_id, action_id, occurred_at
        FROM known_completions
       WHERE rn = 1
    ),
    second_completion AS (
      SELECT DISTINCT ON (k.enrollment_id)
             k.enrollment_id, k.delivery_id, k.action_id, k.occurred_at
        FROM known_completions k
        JOIN first_completion f ON f.enrollment_id = k.enrollment_id
       WHERE k.action_id <> f.action_id
         AND k.occurred_at >= f.occurred_at + interval '168 hours'
         AND k.occurred_at < (SELECT window_end FROM enrolled en WHERE en.id = k.enrollment_id)
         AND k.occurred_at <= $2::timestamptz
       ORDER BY k.enrollment_id, k.occurred_at, k.delivery_id
    ),
    other_role_completions AS (
      SELECT ev.enrollment_id, count(*)::int AS total
        FROM public.owner_pilot_actor_evidence ev
        JOIN enrolled en ON en.id = ev.enrollment_id
       WHERE ev.event = 'completion'
         AND ev.actor_user_id = en.owner_user_id
         AND ev.actor_role_at_time <> 'owner'
         AND ev.occurred_at >= en.enrolled_at
         AND ev.occurred_at < en.window_end
         AND ev.occurred_at <= $2::timestamptz
       GROUP BY ev.enrollment_id
    ),
    unknown_completions AS (
      SELECT en.id AS enrollment_id, count(*)::int AS total
        FROM enrolled en
        JOIN public.deliveries d
          ON d.created_by = en.owner_user_id
         AND d.counted
        JOIN public.output_versions v
          ON v.id = d.version_id
         AND v.workspace_id = d.workspace_id
         AND v.approval_state = 'approved'
        JOIN public.workspaces w
          ON w.id = d.workspace_id
         AND w.market = en.market
         AND NOT w.is_demo
         AND NOT w.is_internal
       WHERE coalesce(d.verified_at, d.created_at) >= en.enrolled_at
         AND coalesce(d.verified_at, d.created_at) < en.window_end
         AND coalesce(d.verified_at, d.created_at) <= $2::timestamptz
         AND NOT EXISTS (
           SELECT 1 FROM public.owner_pilot_actor_evidence ev
            WHERE ev.enrollment_id = en.id
              AND ev.delivery_id = d.id
         )
       GROUP BY en.id
    ),
    known_counts AS (
      SELECT enrollment_id, count(*)::int AS total
        FROM known_completions
       GROUP BY enrollment_id
    ),
    -- Phase 21: the photo round trip, measured from the owner's own uploads and
    -- caption runs inside the enrolment window. An upload is not a delivery; the
    -- funnel stops at "used a photo in a caption" and the delivery columns above
    -- stay the only success measure.
    photo_round_trip AS (
      SELECT en.id AS enrollment_id,
             EXISTS (
               SELECT 1 FROM public.assets a
                WHERE a.uploaded_by = en.owner_user_id
                  AND a.kind = 'image'
                  AND a.created_at >= en.enrolled_at
                  AND a.created_at <= $2::timestamptz
             ) AS photo_uploaded,
             EXISTS (
               SELECT 1 FROM public.assets a
                WHERE a.uploaded_by = en.owner_user_id
                  AND a.kind = 'image'
                  AND a.rights_status = 'approved'
                  AND a.rights_confirmed_at >= en.enrolled_at
                  AND a.rights_confirmed_at <= $2::timestamptz
             ) AS photo_approved,
             EXISTS (
               SELECT 1 FROM public.action_runs r
                 JOIN public.actions act
                   ON act.id = r.action_id AND act.workspace_id = r.workspace_id
                WHERE r.requested_by = en.owner_user_id
                  AND act.template_key = 'social-post'
                  AND r.input ? 'asset_id'
                  AND r.created_at >= en.enrolled_at
                  AND r.created_at <= $2::timestamptz
             ) AS photo_caption_run
        FROM enrolled en
    )
    SELECT en.owner_code,
           en.market,
           en.status,
           en.enrolled_at::text AS enrolled_at,
           en.acquisition_source,
           en.onboarding_help,
           en.ownership_claim,
           en.contact_channel,
           en.experiment_order,
           en.email_arm,
           gate.gate_rank,
           f.occurred_at::text AS first_completion_at,
           s.occurred_at::text AS second_completion_at,
           coalesce(t.total, 0)::int AS known_owner_completion_count,
           coalesce(o.total, 0)::int AS other_role_completion_count,
           coalesce(u.total, 0)::int AS unknown_qualifying_delivery_count,
           coalesce(p.photo_uploaded, false) AS photo_uploaded,
           coalesce(p.photo_approved, false) AS photo_approved,
           coalesce(p.photo_caption_run, false) AS photo_caption_run
      FROM enrolled en
      LEFT JOIN mutually_eligible_gate gate ON gate.id = en.id
      LEFT JOIN first_completion f ON f.enrollment_id = en.id
      LEFT JOIN second_completion s ON s.enrollment_id = en.id
      LEFT JOIN known_counts t ON t.enrollment_id = en.id
      LEFT JOIN other_role_completions o ON o.enrollment_id = en.id
      LEFT JOIN unknown_completions u ON u.enrollment_id = en.id
      LEFT JOIN photo_round_trip p ON p.enrollment_id = en.id
     ORDER BY en.enrolled_at, en.owner_code`, [input.cohort, input.asOf]);

  return { ...summarizePilotRows(result.rows as unknown as PilotOwnerRow[], input), ...(await emailExperiment(client, input)) };
}

/**
 * Phase 21: per-arm mail facts for this cohort. Deliberately separate from the
 * outcome dimensions -- it answers whether the pass actually sent or held mail,
 * and it counts only owners enrolled by the as-of instant so a later enrolment
 * cannot appear in an earlier report.
 */
async function emailExperiment(client: Client, input: { cohort: string; asOf: Date }): Promise<{ emailExperiment: Array<{ arm: string; owners: number; optedIn: number; sent: number; held: number }> }> {
  const result = await client.query(
    `SELECT e.email_arm AS arm,
            count(*)::int AS owners,
            count(*) FILTER (WHERE EXISTS (
              SELECT 1 FROM public.workspace_members m
               WHERE m.user_id = e.owner_user_id
                 AND m.mail_weekly_task
                 AND m.accepted_at IS NOT NULL
            ))::int AS opted_in,
            coalesce(sum((SELECT count(*) FROM public.mail_outbox o
                           WHERE o.kind = 'weekly_task' AND o.state = 'sent'
                             AND o.user_id = e.owner_user_id)), 0)::int AS sent,
            coalesce(sum((SELECT count(*) FROM public.mail_outbox o
                           WHERE o.kind = 'weekly_task' AND o.state = 'held'
                             AND o.user_id = e.owner_user_id)), 0)::int AS held
       FROM public.owner_pilot_enrollments e
      WHERE e.cohort = $1 AND e.enrolled_at <= $2::timestamptz
      GROUP BY e.email_arm
      ORDER BY e.email_arm`,
    [input.cohort, input.asOf],
  );
  return {
    emailExperiment: result.rows.map(row => ({
      arm: String(row.arm),
      owners: count(row.owners),
      optedIn: count(row.opted_in),
      sent: count(row.sent),
      held: count(row.held),
    })),
  };
}

export function summarizePilotRows(rows: PilotOwnerRow[], input: { cohort: string; asOf: Date; week: ReportWeek }): PilotReport {
  const asOfMs = input.asOf.getTime();
  const iso = (value: string | null): string | null => value === null ? null : new Date(value).toISOString();
  const owners: PilotOwner[] = rows.map(row => {
    const rank = row.gate_rank === null ? null : count(row.gate_rank);
    const knownOwnerCompletionCount = count(row.known_owner_completion_count);
    const secondCompletionAt = iso(row.second_completion_at);
    return {
      ownerCode: row.owner_code,
      market: row.market,
      status: row.status,
      enrolledAt: iso(row.enrolled_at)!,
      matured30d: Date.parse(row.enrolled_at) + PILOT_MATURITY_DAYS * 86_400_000 <= asOfMs,
      acquisitionSource: row.acquisition_source,
      onboardingHelp: row.onboarding_help,
      ownershipClaim: row.ownership_claim,
      contactChannel: row.contact_channel,
      experimentOrder: row.experiment_order,
      emailArm: row.email_arm ?? "not_run",
      gateSelected: rank !== null && rank <= PILOT_GATE_LIMIT,
      gateRank: rank,
      firstCompletionAt: iso(row.first_completion_at),
      secondCompletionAt,
      knownOwnerCompletionCount,
      otherRoleCompletionCount: count(row.other_role_completion_count),
      unknownQualifyingDeliveryCount: count(row.unknown_qualifying_delivery_count),
      twoQualifyingDeliveries: knownOwnerCompletionCount >= 2 && secondCompletionAt !== null,
      photoUploaded: row.photo_uploaded === true,
      photoRightsApproved: row.photo_approved === true,
      photoCaptionRun: row.photo_caption_run === true,
    };
  });

  const active = owners.filter(owner => owner.status === "active");
  const matured = owners.filter(owner => owner.matured30d);
  const gateSelected = owners.filter(owner => owner.gateSelected);
  const gateNumerator = gateSelected.filter(owner => owner.twoQualifyingDeliveries).length;
  const eligibleBeforeLimit = owners.filter(owner => owner.gateRank !== null).length;
  const gateOwners = gateSelected;
  const gateDerivation = {
    notHk: owners.filter(owner => owner.market !== "hk").length,
    assistedOrUnknown: owners.filter(owner => owner.market === "hk" && owner.matured30d && owner.gateRank === null && (owner.onboardingHelp !== "none" || !PILOT_GATE_OWNERSHIP.includes(owner.ownershipClaim as typeof PILOT_GATE_OWNERSHIP[number]))).length,
    notMatured: owners.filter(owner => !owner.matured30d).length,
    outsideFirst100: Math.max(0, eligibleBeforeLimit - gateSelected.length),
  };

  const rollup = {
    enrolled: owners.length,
    matured30d: matured.length,
    activeMatured: active.filter(owner => owner.matured30d).length,
    withdrawnMatured: owners.filter(owner => owner.status === "withdrawn" && owner.matured30d).length,
    firstCompletionOwner: matured.filter(owner => owner.firstCompletionAt !== null).length,
    twoQualifyingDeliveries: matured.filter(owner => owner.twoQualifyingDeliveries).length,
    noQualifyingCompletion: matured.filter(owner => owner.firstCompletionAt === null).length,
    unknownHistoryOwners: matured.filter(owner => owner.unknownQualifyingDeliveryCount > 0).length,
    otherRoleOnly: matured.filter(owner => owner.firstCompletionAt === null && owner.otherRoleCompletionCount > 0).length,
  };

  const photoRoundTrip = {
    uploaded: owners.filter(owner => owner.photoUploaded).length,
    rightsApproved: owners.filter(owner => owner.photoRightsApproved).length,
    captionWithPhoto: owners.filter(owner => owner.photoCaptionRun).length,
    captionThenDelivery: owners.filter(owner => owner.photoCaptionRun && owner.firstCompletionAt !== null).length,
  };

  const dimensions = DIMENSIONS.map(dimension => ({
    key: dimension.key,
    label: dimension.label,
    values: DIMENSION_VALUES[dimension.key].map(key => {
      const matching = matured.filter(owner => owner[dimension.key] === key);
      return {
        key,
        enrolled: matching.length,
        firstCompletionOwner: matching.filter(owner => owner.firstCompletionAt !== null).length,
        twoQualifyingDeliveries: matching.filter(owner => owner.twoQualifyingDeliveries).length,
        unknownHistory: matching.filter(owner => owner.unknownQualifyingDeliveryCount > 0).length,
      };
    }),
  }));

  const byMarket = (["hk", "tw"] as const).map(market => {
    const matching = owners.filter(owner => owner.market === market);
    return {
      key: market,
      total: matching.length,
      active: matching.filter(owner => owner.status === "active").length,
      matured30d: matching.filter(owner => owner.status === "active" && owner.matured30d).length,
    };
  });

  return {
    cohort: input.cohort,
    asOf: input.asOf.toISOString(),
    timezone: REPORT_TIMEZONE,
    week: { label: input.week.label, start: input.week.start.toISOString(), end: input.week.end.toISOString() },
    gate: {
      definition: PILOT_GATE_LABEL,
      limit: PILOT_GATE_LIMIT,
      target: PILOT_GATE_TARGET,
      decision: gateOwners.length < PILOT_GATE_LIMIT ? "pending" : gateNumerator >= PILOT_GATE_TARGET ? "met" : "missed",
      eligibleBeforeLimit,
      selected: gateOwners.length,
      denominator: gateOwners.length,
      numerator: gateNumerator,
      rate: gateOwners.length === 0 ? null : gateNumerator / gateOwners.length,
      exclusions: gateDerivation,
      missingHistory: gateOwners.filter(owner => owner.unknownQualifyingDeliveryCount > 0).length,
    },
    rollup,
    enrollment: {
      total: owners.length,
      active: active.length,
      withdrawn: owners.length - active.length,
      matured30d: matured.length,
      notYetMatured: owners.length - matured.length,
      byMarket,
    },
    owners,
    photoRoundTrip,
    dimensions,
    limitations: PILOT_LIMITATIONS,
  };
}
