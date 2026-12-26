import { completeWorkspaceScan } from "@/lib/workspace/completion";
import { postProcessWorkspaceScan } from "@/lib/workspace/post-process";
import { collectWebsiteChecksForJob } from "@/lib/workspace/website-evidence";
import { waitUntil } from "@vercel/functions";
import {
  collectScanProviders,
  processScan,
  persistScanDiff,
  persistAeoSnapshots,
  type ScanProcessResult,
  type ScanProviderCollector,
} from "@sme-scanner/scan-engine";
import { persistEvidenceSnapshots } from "@/lib/evidence/persist";
import { getPool } from "@/lib/db/client";
import { createScanExecutionStore, buildTrendDiffDeps, buildAeoSnapshotDeps } from "./execution-store";
import { createFixtureCollector, isScanFixtureName, type ScanFixtureName } from "./fixtures";
import { withEvidenceChecks } from "./instagram-evidence";
import type { ScanBudgetScope } from "@/lib/budgets/scan";

export {
  dispatchToScanWorker,
  resolveScanExecutionRuntime,
  resolveScanExecutionRuntime as resolveScanRuntime,
  type ScanDispatchPath,
  type ScanExecutionRuntimeName,
} from "./dispatch-runtime";

/**
 * `SCAN_SOURCES=live|fixture` (CLAUDE.md 3.2.1). An explicit value always wins;
 * otherwise fixtures are used under vitest (`NODE_ENV=test`) and live providers
 * everywhere else. Preview deployments that lack provider keys set
 * `SCAN_SOURCES=fixture` explicitly.
 */
export type ScanSourceMode = "live" | "fixture";

export function resolveScanSourceMode(env: NodeJS.ProcessEnv = process.env): ScanSourceMode {
  const raw = env.SCAN_SOURCES?.trim().toLowerCase();
  if (raw === "fixture" && env.VERCEL_ENV === "production") {
    // A preview setting copied into production would ship fixture scans to
    // merchants. Fail towards live evidence and say so loudly.
    console.error("[scan] SCAN_SOURCES=fixture is not allowed in production; using live", { category: "scan_sources_fixture_in_production" });
    return "live";
  }
  if (raw === "live" || raw === "fixture") return raw;
  if (raw) console.warn("[scan] SCAN_SOURCES not recognised, using the default", { category: "scan_sources_unrecognised" });
  return env.NODE_ENV === "test" ? "fixture" : "live";
}

/** Optional `SCAN_FIXTURE=<name>` pins one fixture; otherwise the job picks (see resolveFixtureName). */
export function resolveScanFixtureName(env: NodeJS.ProcessEnv = process.env): ScanFixtureName | undefined {
  const raw = env.SCAN_FIXTURE?.trim();
  if (!raw) return undefined;
  if (isScanFixtureName(raw)) return raw;
  console.warn("[scan] SCAN_FIXTURE not recognised, selecting by job", { category: "scan_fixture_unrecognised" });
  return undefined;
}

const checkedLiveCollector = withEvidenceChecks(collectScanProviders);

export function resolveScanCollector(env: NodeJS.ProcessEnv = process.env): ScanProviderCollector {
  return resolveScanSourceMode(env) === "fixture"
    ? withEvidenceChecks(createFixtureCollector(resolveScanFixtureName(env)))
    : checkedLiveCollector;
}

/** processScan's outcomes, plus a claim refused on the spend budget (P3.5a) or the incident pause (P3.5d). */
export type RunScanResult = ScanProcessResult | { status: "at_capacity" } | { status: "paused" };

/** Execute with application-owned SQL and explicit media persistence. */
export async function runScan(
  jobId: string,
  anonymousSessionId: string,
): Promise<RunScanResult> {
  // The engine reports any unclaimed job as already_claimed. The store tells
  // us, here, when the reason was the budget (or the incident pause).
  let refusal: ScanBudgetScope | null = null;
  const result = await processScan(jobId, {
    // The durable scan_completed row is written inside the store's own
    // transaction; only the later PostHog tail needs this Vercel request's
    // lifetime, via waitUntil.
    store: createScanExecutionStore(anonymousSessionId, {
      waitUntil,
      onBudgetRefused: (scope) => {
        refusal = scope;
      },
    }),
    collect: resolveScanCollector(),
    persistEvidence: persistEvidenceSnapshots,
    persistDiff: (id) => persistScanDiff(id, buildTrendDiffDeps(getPool(), id)),
    persistAeoSnapshots: (id) =>
      persistAeoSnapshots(id, buildAeoSnapshotDeps(getPool())),
  });
  if (result.status === "already_claimed" && refusal !== null) {
    return { status: refusal === "scan_paused" ? "paused" : "at_capacity" };
  }
  if (result.status !== "already_claimed") {
    try {
      // Collected here, before the completion claim, and handed in: the
      // snapshot is built inside the completion transaction, which holds row
      // locks and may not make a network call, and the recovery path stays
      // collector-free. Without this the website checks ran once at claim time
      // and never again, so coverage fell to 3 of 4 on the first rescan and the
      // two website templates could never close the prove-change loop.
      const websiteChecks=await collectWebsiteChecksForJob(getPool(),jobId);
      const completion=await completeWorkspaceScan(getPool(),jobId,(db,id)=>postProcessWorkspaceScan(db,id,{websiteChecks}));
      if(completion.status==="retry")console.error("[scan] workspace completion retry",{category:"workspace_completion_retry",jobId});
    }catch{console.error("[scan] workspace completion unavailable",{category:"workspace_completion_unavailable",jobId});}
  }
  return result;
}
