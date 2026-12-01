import type { PoolClient } from "pg";
import type { HoldReason } from "../../lib/mail/decide";
import { WEEKLY_ACTION_ELIGIBILITY_SQL, WEEKLY_WORKSPACE_ELIGIBILITY_SQL } from "../../lib/mail/weekly-task-sql";
import { CAPTION_LINEAGE_SQL } from "../../lib/workspace/caption-lineage-sql";
import { parseZonedTimestamp, REPORT_TIMEZONE, type ReportWeek } from "./week";

/**
 * Owner pilot cohort report. The gate is deliberately narrow and explicit:
 * the first 100 matured Hong Kong owners who were independently onboarded and
 * whose ownership was verified by OAuth or staff assignment. Withdrawn owners
 * and non-activators stay in that fixed denominator.
 *
 * A qualifying delivery is counted and was approved when it occurred.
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
export const PILOT_MATURITY_INTERVAL_SQL = `interval '${PILOT_MATURITY_DAYS * 24} hours'`;
const PILOT_REPEAT_INTERVAL_SQL = `interval '${PILOT_LATER_TASK_MIN_DAYS * 24} hours'`;
export const PILOT_GATE_ELIGIBILITY_SQL = `market = 'hk'
         AND onboarding_help = 'none'
         AND ownership_claim IN (${PILOT_GATE_OWNERSHIP.map(method => `'${method}'`).join(",")})`;

// Pass a fixed SQL expression for a timestamptz column. Keep the full timestamp
// independent of the session's DateStyle and TimeZone for report and import.
export function pilotTimestampSql(column: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

type PilotGateEnrollment = { market: string; onboardingHelp: string; ownershipClaim: string };
export type PilotGateCriteria = "meets_criteria" | "non_hk" | "assisted_or_unverified";

function hasVerifiedPilotOwnership(claim: string): boolean {
  return PILOT_GATE_OWNERSHIP.some(method => method === claim);
}

export function pilotGateCriteria(owner: PilotGateEnrollment): PilotGateCriteria {
  if (owner.market !== "hk") return "non_hk";
  return owner.onboardingHelp === "none" && hasVerifiedPilotOwnership(owner.ownershipClaim)
    ? "meets_criteria" : "assisted_or_unverified";
}

export function isPilotGateEligible(owner: PilotGateEnrollment): boolean {
  return pilotGateCriteria(owner) === "meets_criteria";
}

export type PilotRoleEvidence = "owner" | "not_owner" | "unknown" | null;
export type PilotDimensionKey = "acquisitionSource" | "onboardingHelp" | "ownershipClaim" | "contactChannel" | "experimentOrder" | "emailArm";

export interface PilotOwnerRow {
  owner_code: string;
  market: "hk" | "tw";
  status: "active" | "withdrawn";
  enrolled_at: string;
  matured_30d?: boolean;
  acquisition_source: string;
  onboarding_help: string;
  ownership_claim: string;
  contact_channel: string;
  experiment_order: string;
  /** Phase 21. Absent on a database without 0029, or on an older fixture. */
  email_arm?: string;
  gate_rank: number | null;
  projected_full_denominator_at?: string | null;
  first_owner_task_started_at?: string | null;
  first_completion_at: string | null;
  /** Null without a first delivery. Older saved queries omit this field. */
  repeat_window_available?: boolean | null;
  second_completion_at: string | null;
  known_owner_completion_count: number;
  /** Older saved queries omit the distinct task count. */
  known_owner_task_count?: number;
  other_role_completion_count: number;
  unknown_qualifying_delivery_count: number;
  /** Photo round trip, read from assets, rights audit events and saved runs. */
  photo_uploaded?: boolean;
  photo_approved?: boolean;
  photo_caption_run?: boolean;
  photo_caption_then_delivery?: boolean;
  photo_caption_in_window?: boolean;
  photo_caption_delivered?: boolean;
  photo_caption_edit_delivered?: boolean;
  text_caption_in_window?: boolean;
  text_caption_delivered?: boolean;
  text_caption_edit_delivered?: boolean;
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
  firstOwnerTaskStartedAt: string | null;
  firstCompletionAt: string | null;
  repeatWindowAvailable: boolean | null;
  secondCompletionAt: string | null;
  knownOwnerCompletionCount: number;
  knownOwnerTaskCount: number | null;
  otherRoleCompletionCount: number;
  unknownQualifyingDeliveryCount: number;
  twoQualifyingDeliveries: boolean;
  photoUploaded: boolean;
  photoRightsApproved: boolean;
  photoCaptionRun: boolean;
  photoCaptionThenDelivery: boolean;
  photoCaptionInWindow: boolean;
  photoCaptionDelivered: boolean;
  photoCaptionEditDelivered: boolean;
  textCaptionInWindow: boolean;
  textCaptionDelivered: boolean;
  textCaptionEditDelivered: boolean;
}

export interface PilotSplit {
  enrolled: number;
  firstCompletionOwner: number;
  twoQualifyingDeliveries: number;
  unknownHistory: number;
}

interface PilotDraftAttempts {
  /** Owners with an owner-role run and no evidenced owner-role delivery. */
  attemptedWithoutDelivery: number;
  /** Owners with neither an owner-role run nor an evidenced owner-role delivery. */
  noRecordedAttemptOrDelivery: number;
  /** One diagnosis per owner without an evidenced owner-role delivery, in priority order. */
  withoutOwnerDelivery: {
    roleEvidenceMissing: number;
    otherRoleDelivery: number;
    ownerDraftOnly: number;
    noRecordedDraftOrDelivery: number;
  };
}

interface PilotCaptionPath {
  saved: number;
  deliveredExactVersion: number;
  deliveredManualEdit: number;
}

interface PilotCaptionPaths {
  photoBacked: PilotCaptionPath;
  textOnly: PilotCaptionPath;
}

export interface PilotMailOutcomes {
  sent: number;
  held: number;
  dead: number;
  expired: number;
}

type PilotHoldReasons = Partial<Record<HoldReason, number>>;
type PilotMailTiming = "reported" | "before_assignment" | "unknown";
export type PilotTimedMailOutcomes = PilotMailOutcomes & { heldByReason: PilotHoldReasons };

const NO_MAIL_OUTCOMES: Readonly<PilotMailOutcomes> = { sent: 0, held: 0, dead: 0, expired: 0 };

export interface PilotReport {
  cohort: string;
  asOf: string;
  timezone: typeof REPORT_TIMEZONE;
  week: { label: string; start: string; end: string };
  /** Null when the cutoff precedes the named week. The gate remains cumulative. */
  weekActivity: {
    enrolled: number;
    firstOwnerDeliveries: number;
    qualifyingRepeats: number;
    eligibleHkMatured: number;
  } | null;
  gate: PilotDraftAttempts & {
    definition: string;
    limit: number;
    target: number;
    decision: "pending" | "met" | "missed";
    eligibleBeforeLimit: number;
    /** Day 30 for the 100th eligible enrolment known at the cutoff, while pending. */
    projectedFullDenominatorAt: string | null;
    selected: number;
    denominator: number;
    numerator: number;
    rate: number | null;
    firstCompletionOwner: number;
    withoutQualifyingRepeat: {
      firstDeliveryOnly: number;
      sameTaskOnly: number;
      differentTaskTooSoon: number;
      taskHistoryUnavailable: number;
    };
    repeatWindowAfterFirst: { available: number; closed: number; unknown: number };
    medianHoursToFirstCompletion: number | null;
    exclusions: { notHk: number; assistedOrUnknown: number; notMatured: number; outsideFirst100: number };
    hkOnboardingOrOwnership: { onboardingOnly: number; ownershipOnly: number; both: number };
    missingHistory: number;
    byAcquisitionSource: Array<{ key: string } & PilotSplit>;
    byEmailArm: Array<{ key: string } & PilotSplit & PilotDraftAttempts>;
  };
  rollup: {
    enrolled: number;
    matured30d: number;
    activeMatured: number;
    withdrawnMatured: number;
    /** First qualifying owner delivery among enrolments younger than 30 days at the cutoff. */
    earlyFirstCompletionOwner: number;
    /** Qualifying repeats among enrolments younger than 30 days at the cutoff. */
    earlyTwoQualifyingDeliveries: number;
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
   * The main mail counts start at assignment, or enrolment for not_run.
   * Earlier outcomes and outcomes with unknown assignment timing stay visible.
   * Opt-in counts describe current preferences.
   */
  emailExperiment?: Array<PilotTimedMailOutcomes & {
    arm: string;
    owners: number;
    optedIn: number;
    optedInWithTask: number;
    /** Weekly rows created from enrolment through the cutoff, across all outcome timings. */
    recordedRows: number;
    /** Recorded rows whose terminal timestamp is missing or later than the cutoff. */
    withoutTerminalOutcome: number;
    beforeAssignment: PilotTimedMailOutcomes;
    unknownAssignmentTime: PilotTimedMailOutcomes;
  }>;
  owners: PilotOwner[];
  /**
   * Photo round trip for the owners' own uploads and saved photo-backed runs.
   * Rights history comes from the asset's approval audit events or dated status.
   */
  photoRoundTrip: {
    uploaded: number;
    rightsApproved: number;
    captionWithPhoto: number;
    /** Owners with an evidenced qualifying delivery after their first photo-backed draft. */
    captionThenDelivery: number;
  };
  /** Owners whose 30-day observation window has ended. */
  captionPaths: PilotCaptionPaths;
  /** Owners still in their 30-day observation window at the report cutoff. */
  earlyCaptionPaths: PilotCaptionPaths;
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
  "Active and withdrawn counts use the enrolment status at report time. A later withdrawal can change those counts on a rerun at the same cutoff.",
  "A gate success needs two qualifying deliveries by the owner: a first owner-role completion and a second completion on a different action at least 7 elapsed days after the first, before the 30-day enrolment window closes and no later than the as-of instant.",
  "A recorded draft attempt is an owner-role task run within the 30-day window. Failed runs count as attempts. Manual edits and work outside Kinnso can leave no task-start record. First qualifying deliveries include approved manual work.",
  "For selected owners without a qualifying delivery, the diagnosis checks for missing role evidence first, a delivery in another role second, and an owner-role draft attempt third. The final row counts owners with none of those records. The unknown-history total also includes owners who have a known delivery.",
  "Pilot evidence captures approval, actor role and the enrolment market match at delivery time. A later replacement approval or role change leaves that delivery in the report. Earlier manager or unknown deliveries stay outside the first owner completion.",
  "The roll-up outside the gate is descriptive. It includes assisted, withdrawn and non-HK owners and is not a substitute for the fixed gate denominator.",
  "Only verified oauth_verified or staff_assigned ownership methods enter the gate; contact_preference, email_consent and unknown are roll-up-only. The operator attests the declared method and the import CLI checks a live accepted owner membership in the enrolment market.",
  "The photo rows count owners in real shops in the enrolment market. The rights count includes approvals recorded during the pilot for an earlier upload, including approvals followed by a later rejection. For older rows without approval history, the report can use a dated approval while it remains on the asset.",
  "The final photo row counts an owner who makes any qualifying delivery after their first saved photo-backed draft and before their 30-day window closes. That delivery can be on a different task. Fimmick generation happens outside Kinnso.",
  "The caption comparison counts each path once per owner within their first 30 days through the report cutoff. Owners still under 30 days have partial observation windows. The report shows exact generated-version deliveries and deliveries of approved manual edits traced to a saved caption through version history. Owners can appear in both delivery counts. An edit with missing history only appears in general delivery totals.",
  "Weekly-email arms use the original assignment as of the report cutoff. Recorded mail outcomes for assigned owners start at the assignment time. Dead and expired rows enter the report when the sender records their final state. The report counts rows created from enrolment through the cutoff and shows how many lack a recorded terminal outcome by then. Current claims and leases appear in the outbox check. Earlier outcomes and outcomes with unknown assignment timing are shown alongside those counts. The not_run row begins at enrolment. Each row groups its counted holds by reason. Opt-ins and matching tasks reflect accepted memberships in real workspaces when the report runs. The matching-task count uses task state and scope before delivery checks such as arm, allowlist and weekly deduplication.",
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
 * All windows last the same number of hours, so ranked eligible enrolments
 * mature in order. Only matured ranks enter the selected denominator.
 */
export const PILOT_OWNER_SQL = `WITH RECURSIVE enrolled AS (
      SELECT e.*, e.enrolled_at + ${PILOT_MATURITY_INTERVAL_SQL} AS window_end
        FROM public.owner_pilot_enrollments e
       WHERE e.cohort = $1
         AND e.enrolled_at <= $2::timestamptz
    ),
    eligible_gate_order AS (
      SELECT en.id,
             row_number() OVER (ORDER BY en.enrolled_at, en.id) AS eligible_rank
        FROM enrolled en
       WHERE ${PILOT_GATE_ELIGIBILITY_SQL}
    ),
    known_task_starts AS (
      SELECT ev.enrollment_id, min(ev.occurred_at) AS first_started_at
        FROM public.owner_pilot_actor_evidence ev
        JOIN enrolled en ON en.id = ev.enrollment_id
        JOIN public.workspaces w ON w.id = ev.workspace_id AND NOT w.is_demo AND NOT w.is_internal
       WHERE ev.event = 'task_started'
         AND ev.actor_role_at_time = 'owner'
         AND ev.actor_user_id = en.owner_user_id
         AND ev.occurred_at >= en.enrolled_at
         AND ev.occurred_at < en.window_end
         AND ev.occurred_at <= $2::timestamptz
       GROUP BY ev.enrollment_id
    ),
    known_completions AS (
      SELECT ev.enrollment_id,
             ev.delivery_id,
             ev.action_id,
             ev.occurred_at,
             v.id AS version_id,
             v.created_at AS version_created_at,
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
         -- The evidence trigger records approval at completion time.
         AND v.id = ev.output_version_id
         AND v.action_id = ev.action_id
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
         AND k.occurred_at >= f.occurred_at + ${PILOT_REPEAT_INTERVAL_SQL}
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
         AND (v.approval_state = 'approved' OR (
           v.approval_state = 'superseded' AND v.approved_at <= coalesce(d.verified_at, d.created_at)
         ))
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
      SELECT enrollment_id, count(*)::int AS total, count(DISTINCT action_id)::int AS distinct_tasks
        FROM known_completions
       GROUP BY enrollment_id
    ),
    -- The input snapshot belongs to this run. An action's current inputs may
    -- have changed, and a succeeded run that asked for facts has no version.
    -- The asset row confirms the image identity and scope. A later rights
    -- change leaves the saved caption in the report.
    saved_caption_versions AS (
      SELECT en.id AS enrollment_id, en.window_end, v.id AS version_id, v.workspace_id, v.action_id,
             greatest(r.finished_at, v.created_at) AS saved_at,
             CASE WHEN ref.text_only = 'true'::jsonb THEN 'text_only'
                  WHEN a.id IS NOT NULL AND ref.text_only IS DISTINCT FROM '"true"'::jsonb THEN 'photo_backed' END AS path
        FROM enrolled en
        JOIN public.action_runs r ON r.requested_by = en.owner_user_id
        JOIN public.actions act ON act.id = r.action_id AND act.workspace_id = r.workspace_id
        JOIN public.workspaces w ON w.id = r.workspace_id AND w.market = en.market
        JOIN public.output_versions v
          ON v.action_run_id = r.id AND v.action_id = r.action_id AND v.workspace_id = r.workspace_id
         CROSS JOIN LATERAL (
           SELECT coalesce(r.input #>> '{provided_inputs,asset_id}', r.input->>'asset_id') AS asset_id,
                  coalesce(r.input #> '{provided_inputs,text_only}', r.input->'text_only') AS text_only
         ) ref
         LEFT JOIN public.assets a
           ON a.id = CASE WHEN ref.asset_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
                          THEN ref.asset_id::uuid END
          AND a.workspace_id = r.workspace_id
          AND a.kind = 'image'
          AND (a.location_id IS NULL OR a.location_id = act.location_id)
          AND a.created_at <= r.finished_at
        WHERE act.template_key = 'social-post'
         AND r.agent_key = 'social_post'
         AND r.state = 'succeeded'
         AND NOT w.is_demo AND NOT w.is_internal
         AND r.created_at >= en.enrolled_at
         AND r.finished_at <= $2::timestamptz
         AND v.author_type = 'agent'
         AND v.created_at <= $2::timestamptz
         AND (ref.text_only = 'true'::jsonb OR a.id IS NOT NULL)
    ),
    delivered_caption_actions AS (
       SELECT DISTINCT c.workspace_id, c.action_id
         FROM saved_caption_versions c
         JOIN known_completions k ON k.enrollment_id = c.enrollment_id AND k.action_id = c.action_id
        WHERE c.path IS NOT NULL AND k.occurred_at >= c.saved_at AND k.version_id <> c.version_id
     ),
     caption_versions AS (
       SELECT v.id, v.workspace_id, v.action_id, v.version_no, v.action_run_id, v.author_type
         FROM delivered_caption_actions a
         JOIN public.output_versions v ON v.workspace_id = a.workspace_id AND v.action_id = a.action_id
        WHERE v.created_at <= $2::timestamptz
     ),
     ${CAPTION_LINEAGE_SQL},
     caption_edit_deliveries AS (
       SELECT c.enrollment_id,
              bool_or(c.path = 'photo_backed') AS photo_caption_edit_delivered,
              bool_or(c.path = 'text_only') AS text_caption_edit_delivered
         FROM known_completions k
         JOIN caption_lineage edited ON edited.id = k.version_id AND edited.root_version_id <> edited.id
         JOIN saved_caption_versions c ON c.enrollment_id = k.enrollment_id AND c.version_id = edited.root_version_id
        WHERE c.path IS NOT NULL AND k.occurred_at >= greatest(c.saved_at, k.version_created_at)
        GROUP BY c.enrollment_id
     ),
     caption_outcomes AS (
      SELECT c.enrollment_id,
             min(c.saved_at) FILTER (WHERE c.path = 'photo_backed') AS first_photo_caption_at,
             bool_or(c.path = 'photo_backed') FILTER (WHERE c.saved_at < c.window_end) AS photo_caption_in_window,
             bool_or(c.path = 'text_only') FILTER (WHERE c.saved_at < c.window_end) AS text_caption_in_window,
             bool_or(c.path = 'photo_backed' AND k.version_id IS NOT NULL) AS photo_caption_delivered,
             bool_or(c.path = 'text_only' AND k.version_id IS NOT NULL) AS text_caption_delivered
        FROM saved_caption_versions c
        LEFT JOIN known_completions k
          ON k.enrollment_id = c.enrollment_id AND k.version_id = c.version_id AND k.occurred_at >= c.saved_at
       GROUP BY c.enrollment_id
    ),
    photo_asset_outcomes AS (
       SELECT en.id AS enrollment_id,
              bool_or(a.created_at >= en.enrolled_at) AS photo_uploaded,
              bool_or(
                (a.rights_status = 'approved'
                 AND a.rights_confirmed_at BETWEEN greatest(en.enrolled_at, a.created_at) AND $2::timestamptz)
                OR EXISTS (
                  SELECT 1 FROM public.audit_events ev
                   WHERE ev.workspace_id = a.workspace_id
                     AND ev.entity_type = 'asset' AND ev.entity_id = a.id
                     AND ev.event = 'asset.rights_confirmed' AND ev.actor_type = 'user'
                     AND ev.payload->>'rights_status' = 'approved'
                     AND ev.created_at BETWEEN greatest(en.enrolled_at, a.created_at) AND $2::timestamptz
                )
              ) AS photo_approved
         FROM enrolled en
         JOIN public.assets a ON a.uploaded_by = en.owner_user_id AND a.kind = 'image' AND a.created_at <= $2::timestamptz
         JOIN public.workspaces w ON w.id = a.workspace_id AND w.market = en.market AND NOT w.is_demo AND NOT w.is_internal
        GROUP BY en.id
     ),
     photo_round_trip AS (
       SELECT en.id AS enrollment_id,
              asset.photo_uploaded,
              asset.photo_approved,
             c.first_photo_caption_at IS NOT NULL AS photo_caption_run,
             EXISTS (
               SELECT 1 FROM known_completions k
                WHERE k.enrollment_id = en.id
                  AND k.occurred_at > c.first_photo_caption_at
             ) AS photo_caption_then_delivery
        FROM enrolled en
        LEFT JOIN caption_outcomes c ON c.enrollment_id = en.id
         LEFT JOIN photo_asset_outcomes asset ON asset.enrollment_id = en.id
    )
    SELECT en.owner_code,
           en.market,
           en.status,
           ${pilotTimestampSql("en.enrolled_at")} AS enrolled_at,
           en.window_end <= $2::timestamptz AS matured_30d,
           en.acquisition_source,
           en.onboarding_help,
           en.ownership_claim,
           en.contact_channel,
           en.experiment_order,
           CASE WHEN en.email_arm_assigned_at > $2::timestamptz THEN 'not_run' ELSE en.email_arm END AS email_arm,
           CASE WHEN en.window_end <= $2::timestamptz THEN gate.eligible_rank END AS gate_rank,
           CASE WHEN gate.eligible_rank = ${PILOT_GATE_LIMIT} AND en.window_end > $2::timestamptz
                THEN ${pilotTimestampSql("en.window_end")} END AS projected_full_denominator_at,
           ${pilotTimestampSql("starts.first_started_at")} AS first_owner_task_started_at,
           ${pilotTimestampSql("f.occurred_at")} AS first_completion_at,
           f.occurred_at + ${PILOT_REPEAT_INTERVAL_SQL} < en.window_end AS repeat_window_available,
           ${pilotTimestampSql("s.occurred_at")} AS second_completion_at,
           coalesce(t.total, 0)::int AS known_owner_completion_count,
           coalesce(t.distinct_tasks, 0)::int AS known_owner_task_count,
           coalesce(o.total, 0)::int AS other_role_completion_count,
           coalesce(u.total, 0)::int AS unknown_qualifying_delivery_count,
           coalesce(p.photo_uploaded, false) AS photo_uploaded,
           coalesce(p.photo_approved, false) AS photo_approved,
           coalesce(p.photo_caption_run, false) AS photo_caption_run,
           coalesce(p.photo_caption_then_delivery, false) AS photo_caption_then_delivery,
           coalesce(c.photo_caption_in_window, false) AS photo_caption_in_window,
           coalesce(c.photo_caption_delivered, false) AS photo_caption_delivered,
            coalesce(edit.photo_caption_edit_delivered, false) AS photo_caption_edit_delivered,
           coalesce(c.text_caption_in_window, false) AS text_caption_in_window,
           coalesce(c.text_caption_delivered, false) AS text_caption_delivered,
            coalesce(edit.text_caption_edit_delivered, false) AS text_caption_edit_delivered
      FROM enrolled en
      LEFT JOIN eligible_gate_order gate ON gate.id = en.id
      LEFT JOIN known_task_starts starts ON starts.enrollment_id = en.id
       LEFT JOIN first_completion f ON f.enrollment_id = en.id
      LEFT JOIN second_completion s ON s.enrollment_id = en.id
      LEFT JOIN known_counts t ON t.enrollment_id = en.id
      LEFT JOIN other_role_completions o ON o.enrollment_id = en.id
      LEFT JOIN unknown_completions u ON u.enrollment_id = en.id
      LEFT JOIN photo_round_trip p ON p.enrollment_id = en.id
       LEFT JOIN caption_outcomes c ON c.enrollment_id = en.id
      LEFT JOIN caption_edit_deliveries edit ON edit.enrollment_id = en.id
     ORDER BY en.enrolled_at, en.owner_code`;

/**
 * Sent and held rows are terminal in the outbox. The repository records the
 * send time in sent_at and stamps updated_at when it holds a row, including a
 * later opt-out. Membership switches have no historical snapshot here.
 */
export const PILOT_MAIL_SQL = `WITH enrolled AS (
      SELECT owner_user_id, enrolled_at, email_arm_assigned_at,
              CASE WHEN email_arm_assigned_at > $2::timestamptz THEN 'not_run' ELSE email_arm END AS arm
        FROM public.owner_pilot_enrollments
       WHERE cohort = $1 AND enrolled_at <= $2::timestamptz
    ), arm_counts AS (
      SELECT e.arm,
             count(*)::int AS owners,
             count(*) FILTER (WHERE prefs.opted_in)::int AS opted_in,
             count(*) FILTER (WHERE prefs.has_task)::int AS opted_in_with_task
        FROM enrolled e
       CROSS JOIN LATERAL (
         SELECT count(*) > 0 AS opted_in,
                bool_or(EXISTS (
                  SELECT 1 FROM public.actions a
                   WHERE a.workspace_id = m.workspace_id AND ${WEEKLY_ACTION_ELIGIBILITY_SQL}
                )) AS has_task
           FROM public.workspace_members m
           JOIN public.workspaces w ON w.id = m.workspace_id
          WHERE m.user_id = e.owner_user_id
            AND m.mail_weekly_task
            AND m.accepted_at IS NOT NULL
            AND ${WEEKLY_WORKSPACE_ELIGIBILITY_SQL}
       ) prefs
       GROUP BY e.arm
    ), mail_by_state AS (
       SELECT e.arm, o.state, o.hold_reason,
              CASE WHEN outcome.at IS NULL OR outcome.at > $2::timestamptz THEN NULL
                   WHEN e.arm = 'not_run' THEN 'reported'
                   WHEN e.email_arm_assigned_at IS NULL THEN 'unknown'
                   WHEN outcome.at < e.email_arm_assigned_at THEN 'before_assignment'
                   ELSE 'reported' END AS timing,
              count(*)::int AS total
         FROM enrolled e
         JOIN public.mail_outbox o ON o.user_id = e.owner_user_id AND o.kind = 'weekly_task'
          AND o.created_at BETWEEN e.enrolled_at AND $2::timestamptz
        CROSS JOIN LATERAL (
          SELECT CASE WHEN o.state = 'sent' THEN o.sent_at
                      WHEN o.state IN ('held', 'dead', 'expired') THEN o.updated_at END AS at
        ) outcome
        GROUP BY e.arm, o.state, o.hold_reason, timing
     ), mail_by_timing AS (
       SELECT arm, timing, sum(total) AS recorded_rows,
              jsonb_build_object(
                'sent', coalesce(sum(total) FILTER (WHERE state = 'sent'), 0),
                'held', coalesce(sum(total) FILTER (WHERE state = 'held'), 0),
                'dead', coalesce(sum(total) FILTER (WHERE state = 'dead'), 0),
                'expired', coalesce(sum(total) FILTER (WHERE state = 'expired'), 0)
              ) AS outcomes,
              jsonb_object_agg(hold_reason, total) FILTER (WHERE state = 'held') AS held_by_reason
         FROM mail_by_state
        GROUP BY arm, timing
     ), arm_mail AS (
       SELECT arm, sum(recorded_rows)::int AS recorded_rows,
              coalesce(sum(recorded_rows) FILTER (WHERE timing IS NULL), 0)::int AS without_terminal_outcome,
              jsonb_object_agg(timing, outcomes) FILTER (WHERE timing IS NOT NULL) AS outcomes,
              jsonb_object_agg(timing, held_by_reason) FILTER (WHERE timing IS NOT NULL AND held_by_reason IS NOT NULL) AS holds_by_timing
         FROM mail_by_timing
        GROUP BY arm
     )
     SELECT c.arm, c.owners, c.opted_in, c.opted_in_with_task,
             coalesce(m.recorded_rows, 0) AS recorded_rows,
             coalesce(m.without_terminal_outcome, 0) AS without_terminal_outcome,
            coalesce(m.outcomes, '{}'::jsonb) AS outcomes,
            coalesce(m.holds_by_timing, '{}'::jsonb) AS holds_by_timing
       FROM arm_counts c
       LEFT JOIN arm_mail m ON m.arm = c.arm
      ORDER BY c.arm`;

interface PilotReportWindow {
  cohort: string;
  asOf: Date | string;
  week: ReportWeek;
}

export async function collectPilotReport(client: Client, input: PilotReportWindow): Promise<PilotReport> {
  const parameters = [input.cohort, input.asOf];
  const owners = await client.query<PilotOwnerRow>(PILOT_OWNER_SQL, parameters);
  const mail = await client.query<{
    arm: string;
    owners: number;
    opted_in: number;
    opted_in_with_task: number;
    recorded_rows: number;
    without_terminal_outcome: number;
    outcomes: Partial<Record<PilotMailTiming, PilotMailOutcomes>>;
    holds_by_timing: Partial<Record<PilotMailTiming, PilotHoldReasons>>;
  }>(PILOT_MAIL_SQL, parameters);
  return {
    ...summarizePilotRows(owners.rows, input),
    emailExperiment: mail.rows.map(row => {
      const outcomesAt = (timing: PilotMailTiming): PilotTimedMailOutcomes => ({
        ...(row.outcomes[timing] ?? NO_MAIL_OUTCOMES),
        heldByReason: row.holds_by_timing[timing] ?? {},
      });
      return {
        arm: String(row.arm),
        owners: count(row.owners),
        optedIn: count(row.opted_in),
        optedInWithTask: count(row.opted_in_with_task),
        recordedRows: count(row.recorded_rows),
        withoutTerminalOutcome: count(row.without_terminal_outcome),
        ...outcomesAt("reported"),
        beforeAssignment: outcomesAt("before_assignment"),
        unknownAssignmentTime: outcomesAt("unknown"),
      };
    }),
  };
}

function countCaptionPaths(owners: readonly PilotOwner[]): PilotCaptionPaths {
  return {
    photoBacked: {
      saved: owners.filter(owner => owner.photoCaptionInWindow).length,
      deliveredExactVersion: owners.filter(owner => owner.photoCaptionDelivered).length,
      deliveredManualEdit: owners.filter(owner => owner.photoCaptionEditDelivered).length,
    },
    textOnly: {
      saved: owners.filter(owner => owner.textCaptionInWindow).length,
      deliveredExactVersion: owners.filter(owner => owner.textCaptionDelivered).length,
      deliveredManualEdit: owners.filter(owner => owner.textCaptionEditDelivered).length,
    },
  };
}

function summarizeSplit(owners: readonly PilotOwner[]): PilotSplit {
  return {
    enrolled: owners.length,
    firstCompletionOwner: owners.filter(owner => owner.firstCompletionAt !== null).length,
    twoQualifyingDeliveries: owners.filter(owner => owner.twoQualifyingDeliveries).length,
    unknownHistory: owners.filter(owner => owner.unknownQualifyingDeliveryCount > 0).length,
  };
}

function summarizeDraftAttempts(owners: readonly PilotOwner[]): PilotDraftAttempts {
  const withoutDelivery = owners.filter(owner => owner.firstCompletionAt === null);
  const attemptedWithoutDelivery = withoutDelivery.filter(owner => owner.firstOwnerTaskStartedAt !== null).length;
  const withoutOwnerDelivery = { roleEvidenceMissing: 0, otherRoleDelivery: 0, ownerDraftOnly: 0, noRecordedDraftOrDelivery: 0 };
  for (const owner of withoutDelivery) {
    if (owner.unknownQualifyingDeliveryCount > 0) withoutOwnerDelivery.roleEvidenceMissing++;
    else if (owner.otherRoleCompletionCount > 0) withoutOwnerDelivery.otherRoleDelivery++;
    else if (owner.firstOwnerTaskStartedAt !== null) withoutOwnerDelivery.ownerDraftOnly++;
    else withoutOwnerDelivery.noRecordedDraftOrDelivery++;
  }
  return {
    attemptedWithoutDelivery,
    noRecordedAttemptOrDelivery: withoutDelivery.length - attemptedWithoutDelivery,
    withoutOwnerDelivery,
  };
}

function summarizeWeekActivity(owners: readonly PilotOwner[], week: ReportWeek, asOfMs: number): PilotReport["weekActivity"] {
  const start = week.start.getTime();
  const end = week.end.getTime();
  if (asOfMs < start) return null;
  const duringWeek = (at: number) => at >= start && at < end && at <= asOfMs;
  // SQL already applies the exact cutoff to deliveries and maturity. The week
  // boundaries are whole seconds, so truncating to milliseconds preserves their comparisons.
  return {
    enrolled: owners.filter(owner => duringWeek(Date.parse(owner.enrolledAt))).length,
    firstOwnerDeliveries: owners.filter(owner => owner.firstCompletionAt !== null && duringWeek(Date.parse(owner.firstCompletionAt))).length,
    qualifyingRepeats: owners.filter(owner => owner.twoQualifyingDeliveries && owner.secondCompletionAt !== null && duringWeek(Date.parse(owner.secondCompletionAt))).length,
    eligibleHkMatured: owners.filter(owner => owner.matured30d && isPilotGateEligible(owner) &&
      duringWeek(Date.parse(owner.enrolledAt) + PILOT_MATURITY_DAYS * 86_400_000)).length,
  };
}

export function summarizePilotRows(rows: PilotOwnerRow[], input: PilotReportWindow): PilotReport {
  const asOf = typeof input.asOf === "string" ? input.asOf : input.asOf.toISOString();
  const asOfMs = Date.parse(asOf);
  const iso = (value: string | null): string | null => {
    if (value === null) return null;
    // Current SQL returns explicit UTC timestamps. Accept the plain timestamp
    // strings produced by older decision packs as well.
    return parseZonedTimestamp(value, 6) ?? new Date(value).toISOString();
  };
  const owners: PilotOwner[] = rows.map(row => {
    const rank = row.gate_rank === null ? null : count(row.gate_rank);
    const knownOwnerCompletionCount = count(row.known_owner_completion_count);
    const secondCompletionAt = iso(row.second_completion_at);
    return {
      ownerCode: row.owner_code,
      market: row.market,
      status: row.status,
      enrolledAt: iso(row.enrolled_at)!,
      // PostgreSQL compares the full timestamp. JavaScript Dates truncate microseconds.
      matured30d: row.matured_30d ?? (Date.parse(row.enrolled_at) + PILOT_MATURITY_DAYS * 86_400_000 <= asOfMs),
      acquisitionSource: row.acquisition_source,
      onboardingHelp: row.onboarding_help,
      ownershipClaim: row.ownership_claim,
      contactChannel: row.contact_channel,
      experimentOrder: row.experiment_order,
      emailArm: row.email_arm ?? "not_run",
      gateSelected: rank !== null && rank <= PILOT_GATE_LIMIT,
      gateRank: rank,
      firstOwnerTaskStartedAt: iso(row.first_owner_task_started_at ?? null),
      firstCompletionAt: iso(row.first_completion_at),
      repeatWindowAvailable: row.repeat_window_available ?? (secondCompletionAt === null ? null : true),
      secondCompletionAt,
      knownOwnerCompletionCount,
      knownOwnerTaskCount: row.known_owner_task_count ?? null,
      otherRoleCompletionCount: count(row.other_role_completion_count),
      unknownQualifyingDeliveryCount: count(row.unknown_qualifying_delivery_count),
      twoQualifyingDeliveries: knownOwnerCompletionCount >= 2 && secondCompletionAt !== null,
      photoUploaded: row.photo_uploaded === true,
      photoRightsApproved: row.photo_approved === true,
      photoCaptionRun: row.photo_caption_run === true,
      photoCaptionThenDelivery: row.photo_caption_then_delivery === true,
      photoCaptionInWindow: row.photo_caption_in_window === true,
      photoCaptionDelivered: row.photo_caption_delivered === true,
      photoCaptionEditDelivered: row.photo_caption_edit_delivered === true,
      textCaptionInWindow: row.text_caption_in_window === true,
      textCaptionDelivered: row.text_caption_delivered === true,
      textCaptionEditDelivered: row.text_caption_edit_delivered === true,
    };
  });

  const active = owners.filter(owner => owner.status === "active");
  const matured = owners.filter(owner => owner.matured30d);
  const notYetMatured = owners.filter(owner => !owner.matured30d);
  const gateOwners = owners.filter(owner => owner.gateSelected);
  const gateNumerator = gateOwners.filter(owner => owner.twoQualifyingDeliveries).length;
  const withoutQualifyingRepeat = { firstDeliveryOnly: 0, sameTaskOnly: 0, differentTaskTooSoon: 0, taskHistoryUnavailable: 0 };
  const repeatWindowAfterFirst = { available: 0, closed: 0, unknown: 0 };
  for (const owner of gateOwners) {
    if (owner.firstCompletionAt === null) continue;
    if (owner.repeatWindowAvailable === true) repeatWindowAfterFirst.available++;
    else if (owner.repeatWindowAvailable === false) repeatWindowAfterFirst.closed++;
    else repeatWindowAfterFirst.unknown++;

    if (owner.twoQualifyingDeliveries) continue;
    if (owner.knownOwnerCompletionCount === 1) withoutQualifyingRepeat.firstDeliveryOnly++;
    else if (owner.knownOwnerTaskCount === 1) withoutQualifyingRepeat.sameTaskOnly++;
    else if (owner.knownOwnerTaskCount !== null && owner.knownOwnerTaskCount > 1) withoutQualifyingRepeat.differentTaskTooSoon++;
    else withoutQualifyingRepeat.taskHistoryUnavailable++;
  }
  const eligibleBeforeLimit = owners.filter(owner => owner.gateRank !== null).length;
  const projectedFullDenominatorAt = iso(rows.find(row => row.projected_full_denominator_at != null)?.projected_full_denominator_at ?? null);
  const hkOwners = owners.filter(owner => owner.market === "hk");
  const eligibleHk = hkOwners.filter(isPilotGateEligible);
  const hkWithVerifiedOwnership = hkOwners.filter(owner => hasVerifiedPilotOwnership(owner.ownershipClaim)).length;
  const hkWithIndependentOnboarding = hkOwners.filter(owner => owner.onboardingHelp === "none").length;
  const hkOnboardingOrOwnership = {
    onboardingOnly: hkWithVerifiedOwnership - eligibleHk.length,
    ownershipOnly: hkWithIndependentOnboarding - eligibleHk.length,
    both: hkOwners.length - hkWithVerifiedOwnership - hkWithIndependentOnboarding + eligibleHk.length,
  };
  const gateDerivation = {
    notHk: owners.length - hkOwners.length,
    assistedOrUnknown: hkOwners.length - eligibleHk.length,
    notMatured: eligibleHk.filter(owner => !owner.matured30d).length,
    outsideFirst100: eligibleBeforeLimit - gateOwners.length,
  };
  const firstDeliveryHours = gateOwners.flatMap(owner => owner.firstCompletionAt === null ? [] : [
    (Date.parse(owner.firstCompletionAt) - Date.parse(owner.enrolledAt)) / 3_600_000,
  ]).sort((a, b) => a - b);
  const delivered = firstDeliveryHours.length;
  const medianHoursToFirstCompletion = delivered === 0 ? null : (
    firstDeliveryHours[Math.floor((delivered - 1) / 2)]! + firstDeliveryHours[Math.floor(delivered / 2)]!
  ) / 2;

  const rollup = {
    enrolled: owners.length,
    matured30d: matured.length,
    activeMatured: active.filter(owner => owner.matured30d).length,
    withdrawnMatured: owners.filter(owner => owner.status === "withdrawn" && owner.matured30d).length,
    earlyFirstCompletionOwner: notYetMatured.filter(owner => owner.firstCompletionAt !== null).length,
    earlyTwoQualifyingDeliveries: notYetMatured.filter(owner => owner.twoQualifyingDeliveries).length,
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
    captionThenDelivery: owners.filter(owner => owner.photoCaptionThenDelivery).length,
  };

  const dimensions = DIMENSIONS.map(dimension => ({
    key: dimension.key,
    label: dimension.label,
    values: DIMENSION_VALUES[dimension.key].map(key => ({
      key,
      ...summarizeSplit(matured.filter(owner => owner[dimension.key] === key)),
    })),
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
    asOf,
    timezone: REPORT_TIMEZONE,
    week: { label: input.week.label, start: input.week.start.toISOString(), end: input.week.end.toISOString() },
    weekActivity: summarizeWeekActivity(owners, input.week, asOfMs),
    gate: {
      definition: PILOT_GATE_LABEL,
      limit: PILOT_GATE_LIMIT,
      target: PILOT_GATE_TARGET,
      decision: gateOwners.length < PILOT_GATE_LIMIT ? "pending" : gateNumerator >= PILOT_GATE_TARGET ? "met" : "missed",
      eligibleBeforeLimit,
      projectedFullDenominatorAt,
      selected: gateOwners.length,
      denominator: gateOwners.length,
      numerator: gateNumerator,
      rate: gateOwners.length === 0 ? null : gateNumerator / gateOwners.length,
      firstCompletionOwner: delivered,
      withoutQualifyingRepeat,
      repeatWindowAfterFirst,
      medianHoursToFirstCompletion,
      ...summarizeDraftAttempts(gateOwners),
      exclusions: gateDerivation,
      hkOnboardingOrOwnership,
      missingHistory: gateOwners.filter(owner => owner.unknownQualifyingDeliveryCount > 0).length,
      byAcquisitionSource: DIMENSION_VALUES.acquisitionSource.map(key => ({
        key,
        ...summarizeSplit(gateOwners.filter(owner => owner.acquisitionSource === key)),
      })),
      byEmailArm: DIMENSION_VALUES.emailArm.map(key => {
        const armOwners = gateOwners.filter(owner => owner.emailArm === key);
        return { key, ...summarizeSplit(armOwners), ...summarizeDraftAttempts(armOwners) };
      }),
    },
    rollup,
    enrollment: {
      total: owners.length,
      active: active.length,
      withdrawn: owners.length - active.length,
      matured30d: matured.length,
      notYetMatured: notYetMatured.length,
      byMarket,
    },
    owners,
    photoRoundTrip,
    captionPaths: countCaptionPaths(matured),
    earlyCaptionPaths: countCaptionPaths(notYetMatured),
    dimensions,
    limitations: PILOT_LIMITATIONS,
  };
}
