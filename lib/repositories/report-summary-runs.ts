import "server-only";
import type { Pool } from "pg";
import { checkAiBudget } from "@/lib/budgets/ai";
import { withTransaction } from "@/lib/db/transaction";
import type { LLMUsage } from "@/lib/llm";
import { cachedSummaryFor, REPORT_SUMMARY_RETRY_SECONDS, type ExecutiveSummarySource, type SummaryLocale } from "@/lib/report/executive-summary";
import { artifactRepository } from "./artifacts";

type ReserveInput = { jobId: string; locale: SummaryLocale; model: string };
type FinishInput = { id: string; usage: LLMUsage; costUsd: number | null };

export function reportSummaryRunRepository(pool?: Pick<Pool, "connect">) {
  return {
    reserve({ jobId, locale, model }: ReserveInput): Promise<string | null> {
      return withTransaction(async (client) => {
        await client.query("SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'");
        const { rows: [job] } = await client.query<{ workspace_id: string | null } & ExecutiveSummarySource["cached"]>(
          `SELECT workspace_id, summary_zh, summary_en, summary_tw FROM audit_jobs
           WHERE id=$1 AND status IN ('done','partial') AND overall_score IS NOT NULL
           FOR NO KEY UPDATE`,
          [jobId],
        );
        if (!job || cachedSummaryFor(job, locale)) return null;
        const recent = await client.query(
          `SELECT 1 FROM report_summary_runs
           WHERE job_id=$1 AND locale=$2 AND started_at > now() - $3::int * interval '1 second'
           LIMIT 1`,
          [jobId, locale, REPORT_SUMMARY_RETRY_SECONDS],
        );
        if (recent.rows.length) return null;
        const decision = await checkAiBudget(() => artifactRepository(client).aiSpend24h(job.workspace_id), { entry: "report_summary" });
        if (!decision.allowed) return null;
        const { rows: [run] } = await client.query<{ id: string }>(
          "INSERT INTO report_summary_runs(job_id, workspace_id, locale, model) VALUES($1,$2,$3,$4) RETURNING id",
          [jobId, job.workspace_id, locale, model],
        );
        return run.id;
      }, pool);
    },
    finish({ id, usage, costUsd }: FinishInput): Promise<void> {
      return withTransaction(async (client) => {
        await client.query("SET LOCAL statement_timeout = '3s'; SET LOCAL lock_timeout = '1s'");
        const result = await client.query(
          `UPDATE report_summary_runs SET finished_at=now(), input_tokens=$2, output_tokens=$3, cost_usd=$4
           WHERE id=$1 AND finished_at IS NULL`,
          [id, usage.inputTokens, usage.outputTokens, costUsd],
        );
        if (result.rowCount !== 1) throw new Error("report_summary_settlement_conflict");
      }, pool);
    },
  };
}

export type ReportSummaryRunRepository = ReturnType<typeof reportSummaryRunRepository>;
