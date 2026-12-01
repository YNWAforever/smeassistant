// Owner weekly pilot cohort (neon/migrations/0028_owner_pilot_cohort.sql).
// The migration is authoritative for defaults, checks, grants, RLS, evidence
// capture triggers and partial unique indexes; this schema mirrors the columns
// and relationships so db:types and the missing-columns report stay consistent.
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  check,
  foreignKey,
  index,
  primaryKey,
  unique,
  uniqueIndex,
  pgPolicy,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { actionRuns, actions, deliveries, locations, outputVersions, workspaces } from "./business";
import { appUsers } from "./identity";

export const ownerPilotEnrollments = pgTable("owner_pilot_enrollments", {
  id: uuid("id").notNull().default(sql.raw("gen_random_uuid()")),
  cohort: text("cohort").notNull(),
  ownerCode: text("owner_code").notNull(),
  ownerUserId: uuid("owner_user_id").notNull(),
  market: text("market").notNull(),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true, mode: "string" }).notNull(),
  status: text("status").notNull().default(sql.raw("'active'::text")),
  acquisitionSource: text("acquisition_source").notNull(),
  onboardingHelp: text("onboarding_help").notNull(),
  ownershipClaim: text("ownership_claim").notNull(),
  contactChannel: text("contact_channel").notNull(),
  experimentOrder: text("experiment_order").notNull(),
  /** Original pilot email assignment. */
  emailArm: text("email_arm").notNull().default(sql.raw("'not_run'::text")),
  /** Nullable for unassigned owners and assignments from before migration 0030. */
  emailArmAssignedAt: timestamp("email_arm_assigned_at", { withTimezone: true, mode: "string" }),
  importBatch: text("import_batch"),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().default(sql.raw("now()")),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().default(sql.raw("now()")),
}, t => [
  check("owner_pilot_enrollments_cohort_check", sql.raw("(cohort ~ '^[a-z0-9][a-z0-9-]{1,39}$'::text)")),
  check("owner_pilot_enrollments_owner_code_check", sql.raw("(owner_code ~ '^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$'::text)")),
  check("owner_pilot_enrollments_market_check", sql.raw("(market = ANY (ARRAY['hk'::text, 'tw'::text]))")),
  check("owner_pilot_enrollments_status_check", sql.raw("(status = ANY (ARRAY['active'::text, 'withdrawn'::text]))")),
  check("owner_pilot_enrollments_acquisition_source_check", sql.raw("(acquisition_source = ANY (ARRAY['direct'::text, 'partner'::text, 'unknown'::text]))")),
  check("owner_pilot_enrollments_onboarding_help_check", sql.raw("(onboarding_help = ANY (ARRAY['none'::text, 'operator'::text, 'unknown'::text]))")),
  check("owner_pilot_enrollments_ownership_claim_check", sql.raw("(ownership_claim = ANY (ARRAY['oauth_verified'::text, 'staff_assigned'::text, 'contact_preference'::text, 'email_consent'::text, 'unknown'::text]))")),
  check("owner_pilot_enrollments_contact_channel_check", sql.raw("(contact_channel = ANY (ARRAY['whatsapp'::text, 'line'::text, 'phone'::text, 'email'::text, 'in_person'::text, 'unknown'::text]))")),
  check("owner_pilot_enrollments_experiment_order_check", sql.raw("(experiment_order = ANY (ARRAY['ordinary_first'::text, 'guided_first'::text, 'not_run'::text, 'unknown'::text]))")),
  check("owner_pilot_enrollments_email_arm_check", sql.raw("(email_arm = ANY (ARRAY['weekly_email'::text, 'control'::text, 'not_run'::text]))")),
  foreignKey({ name: "owner_pilot_enrollments_owner_user_id_fkey", columns: [t.ownerUserId], foreignColumns: [appUsers.id] }).onDelete("cascade"),
  primaryKey({ name: "owner_pilot_enrollments_pkey", columns: [t.id] }),
  unique("owner_pilot_enrollments_cohort_owner_code_key").on(t.cohort, t.ownerCode),
  unique("owner_pilot_enrollments_cohort_owner_user_id_key").on(t.cohort, t.ownerUserId),
  index("owner_pilot_enrollments_cohort_idx").using("btree", sql.raw("cohort, status, enrolled_at, id")),
  index("owner_pilot_enrollments_cohort_arm_idx").using("btree", sql.raw("cohort, email_arm")),
  index("owner_pilot_enrollments_owner_active_idx").using("btree", t.ownerUserId).where(sql.raw("(status = 'active'::text)")),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const ownerPilotActorEvidence = pgTable("owner_pilot_actor_evidence", {
  id: uuid("id").notNull().default(sql.raw("gen_random_uuid()")),
  enrollmentId: uuid("enrollment_id").notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  locationId: uuid("location_id"),
  event: text("event").notNull(),
  actionId: uuid("action_id").notNull(),
  actionRunId: uuid("action_run_id"),
  outputVersionId: uuid("output_version_id"),
  deliveryId: uuid("delivery_id"),
  actorUserId: uuid("actor_user_id"),
  actorRoleAtTime: text("actor_role_at_time").notNull(),
  occurredAt: timestamp("occurred_at", { withTimezone: true, mode: "string" }).notNull(),
  recordedAt: timestamp("recorded_at", { withTimezone: true, mode: "string" }).notNull().default(sql.raw("now()")),
  source: text("source").notNull().default(sql.raw("'database_trigger'::text")),
}, t => [
  check("owner_pilot_actor_evidence_event_check", sql.raw("(event = ANY (ARRAY['task_started'::text, 'completion'::text]))")),
  check("owner_pilot_actor_evidence_role_check", sql.raw("(actor_role_at_time = ANY (ARRAY['owner'::text, 'manager'::text, 'viewer'::text, 'none'::text]))")),
  check("owner_pilot_actor_evidence_source_check", sql.raw("(source = ANY (ARRAY['database_trigger'::text, 'operator'::text]))")),
  check("owner_pilot_actor_evidence_shape_check", sql.raw("(((event = 'task_started'::text) AND (action_run_id IS NOT NULL) AND (delivery_id IS NULL) AND (output_version_id IS NULL)) OR ((event = 'completion'::text) AND (delivery_id IS NOT NULL) AND (output_version_id IS NOT NULL) AND (action_run_id IS NULL)))")),
  foreignKey({ name: "owner_pilot_actor_evidence_enrollment_id_fkey", columns: [t.enrollmentId], foreignColumns: [((): AnyPgColumn => ownerPilotEnrollments.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_workspace_id_fkey", columns: [t.workspaceId], foreignColumns: [((): AnyPgColumn => workspaces.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_location_id_fkey", columns: [t.locationId], foreignColumns: [((): AnyPgColumn => locations.id)()] }).onDelete("set null"),
  foreignKey({ name: "owner_pilot_actor_evidence_action_id_fkey", columns: [t.actionId], foreignColumns: [((): AnyPgColumn => actions.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_action_run_id_fkey", columns: [t.actionRunId], foreignColumns: [((): AnyPgColumn => actionRuns.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_output_version_id_fkey", columns: [t.outputVersionId], foreignColumns: [((): AnyPgColumn => outputVersions.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_delivery_id_fkey", columns: [t.deliveryId], foreignColumns: [((): AnyPgColumn => deliveries.id)()] }).onDelete("cascade"),
  foreignKey({ name: "owner_pilot_actor_evidence_actor_user_id_fkey", columns: [t.actorUserId], foreignColumns: [((): AnyPgColumn => appUsers.id)()] }).onDelete("set null"),
  primaryKey({ name: "owner_pilot_actor_evidence_pkey", columns: [t.id] }),
  uniqueIndex("owner_pilot_actor_evidence_task_key").on(t.enrollmentId, t.actionRunId).where(sql.raw("event = 'task_started'::text")),
  uniqueIndex("owner_pilot_actor_evidence_completion_key").on(t.enrollmentId, t.deliveryId).where(sql.raw("event = 'completion'::text")),
  index("owner_pilot_actor_evidence_report_idx").using("btree", sql.raw("enrollment_id, event, occurred_at, id")),
  pgPolicy("server_application", { for: "select", to: "sme_app_runtime", using: sql`true` }),
]).enableRLS();
