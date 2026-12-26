import { sql } from "drizzle-orm";
import { boolean, check, index, integer, pgPolicy, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { appUsers } from "./identity";
import { locations, oauthConnections, outputVersions, scanSchedules, workspaceNotifications, workspaces } from "./business";

export const locationScanInputs = pgTable("location_scan_inputs", {
  locationId: uuid("location_id").primaryKey().references(() => locations.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  igHandle: text("ig_handle"),
  revision: integer("revision").notNull().default(1),
  updatedBy: uuid("updated_by").notNull().references(() => appUsers.id),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, table => [
  check("location_scan_inputs_revision_check", sql`${table.revision} > 0`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const reminderOccurrences = pgTable("reminder_occurrences", {
  id: uuid("id").primaryKey().defaultRandom(),
  scheduleId: uuid("schedule_id").notNull().references(() => scanSchedules.id, { onDelete: "cascade" }),
  scheduledAt: timestamp("scheduled_at", { withTimezone: true, mode: "string" }).notNull(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  locationId: uuid("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  outcome: text("outcome").notNull().default("pending"),
  skippedPeriods: integer("skipped_periods").notNull().default(0),
  attemptCount: integer("attempt_count").notNull().default(0),
  lastError: text("last_error"),
  completedAt: timestamp("completed_at", { withTimezone: true, mode: "string" }),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, table => [
  unique("reminder_occurrences_schedule_id_scheduled_at_key").on(table.scheduleId, table.scheduledAt),
  check("reminder_occurrences_outcome_check", sql`${table.outcome} IN ('pending','delivered','skipped','failed')`),
  check("reminder_occurrences_skipped_periods_check", sql`${table.skippedPeriods} >= 0`),
  check("reminder_occurrences_attempt_count_check", sql`${table.attemptCount} >= 0`),
  index("reminder_occurrences_pending_idx").on(table.createdAt, table.id).where(sql`${table.outcome} IN ('pending','failed')`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const reminderRecipientResults = pgTable("reminder_recipient_results", {
  occurrenceId: uuid("occurrence_id").notNull().references(() => reminderOccurrences.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  outcome: text("outcome").notNull(),
  notificationId: uuid("notification_id").references(() => workspaceNotifications.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.occurrenceId, table.userId] }),
  check("reminder_recipient_results_outcome_check", sql`${table.outcome} IN ('delivered','skipped','failed','duplicate')`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const reviewReplyBindings = pgTable("review_reply_bindings", {
  versionId: uuid("version_id").primaryKey().references(() => outputVersions.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  locationId: uuid("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  connectionId: uuid("connection_id").references(() => oauthConnections.id, { onDelete: "set null" }),
  placeId: text("place_id").notNull(),
  reviewName: text("review_name").notNull(),
  reviewRevision: text("review_revision").notNull(),
  factsRevisionId: uuid("facts_revision_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true, mode: "string" }).notNull(),
  createdBy: uuid("created_by").notNull().references(() => appUsers.id),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, table => [
  check("review_reply_bindings_review_name_check", sql`char_length(${table.reviewName}) BETWEEN 1 AND 300`),
  check("review_reply_bindings_review_revision_check", sql`char_length(${table.reviewRevision}) BETWEEN 1 AND 80`),
  check("review_reply_bindings_place_id_check", sql`char_length(${table.placeId}) BETWEEN 1 AND 256`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();

export const rescanReminders = pgTable("rescan_reminders", {
  locationId: uuid("location_id").notNull().references(() => locations.id, { onDelete: "cascade" }),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => appUsers.id, { onDelete: "cascade" }),
  scheduleId: uuid("schedule_id").notNull().references(() => scanSchedules.id, { onDelete: "cascade" }),
  calendar: text("calendar").notNull(),
  enabled: boolean("enabled").notNull(),
  revision: integer("revision").notNull().default(1),
  changedAt: timestamp("changed_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
}, table => [
  primaryKey({ columns: [table.locationId, table.userId] }),
  unique("rescan_reminders_schedule_id_user_id_key").on(table.scheduleId, table.userId),
  check("rescan_reminders_calendar_check", sql`${table.calendar} IN ('legacy_utc', 'Asia/Hong_Kong', 'Asia/Taipei')`),
  check("rescan_reminders_revision_check", sql`${table.revision} > 0`),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();
