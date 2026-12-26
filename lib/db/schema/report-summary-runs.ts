import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, numeric, pgPolicy, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { auditJobs, workspaces } from "./business";

export const reportSummaryRuns = pgTable("report_summary_runs", {
  id: uuid("id").notNull().defaultRandom(),
  jobId: uuid("job_id"),
  workspaceId: uuid("workspace_id"),
  locale: text("locale").notNull(),
  model: text("model").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true, mode: "string" }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true, mode: "string" }),
  inputTokens: integer("input_tokens"),
  outputTokens: integer("output_tokens"),
  costUsd: numeric("cost_usd"),
}, (table) => [
  primaryKey({ name: "report_summary_runs_pkey", columns: [table.id] }),
  foreignKey({ name: "report_summary_runs_job_id_fkey", columns: [table.jobId], foreignColumns: [auditJobs.id] }).onDelete("set null"),
  foreignKey({ name: "report_summary_runs_workspace_id_fkey", columns: [table.workspaceId], foreignColumns: [workspaces.id] }).onDelete("set null"),
  check("report_summary_runs_locale_check", sql`${table.locale} IN ('en', 'zh-HK', 'zh-TW')`),
  check("report_summary_runs_usage_check", sql`${table.inputTokens} >= 0 AND ${table.outputTokens} >= 0 AND ${table.costUsd} >= 0`),
  index("report_summary_runs_started_idx").on(table.startedAt),
  index("report_summary_runs_job_locale_idx").on(table.jobId, table.locale, table.startedAt.desc()),
  index("report_summary_runs_workspace_idx").on(table.workspaceId),
  pgPolicy("server_application", { for: "all", to: "sme_app_runtime", using: sql`true`, withCheck: sql`true` }),
]).enableRLS();
