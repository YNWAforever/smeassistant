import { pathToFileURL } from "node:url";

import type { AllowanceHealth } from "../../lib/ops/allowance-health";
import type { RunHealth } from "../../lib/ops/run-health";
import { exitCodeFor } from "../../lib/ops/exit-code";
import { configureAllowances, runAllowanceCheck } from "./check-allowances";
import { configureRunHealth, runRunHealthCheck } from "./check-run-health";

/**
 * P25 slice A2: one verdict instead of two commands an operator must remember.
 * The checks stay where they are — this composes them, so no query is written
 * twice and a new finding shows up here automatically.
 */

export type StatusVerdict = {
  status: "clear" | "attention";
  lines: string[];
  attention: number;
};

export function combineStatus(runHealth: RunHealth, allowance: AllowanceHealth): StatusVerdict {
  const lines = [
    `run health: ${runHealth.status} (dead mail ${runHealth.deadMail}, retrying ${runHealth.retryingMail}, wedged ${runHealth.wedgedMail}, stuck runs ${runHealth.stuckRuns})`,
    `allowances: ${allowance.status} (${allowance.checked} usage rows, ${allowance.overAllowance} over allowance, ${allowance.allowanceDrift} drifted)`,
  ];
  const findings = [...runHealth.findings, ...allowance.findings];
  for (const finding of findings) lines.push(`  - ${finding}`);
  const attention = runHealth.status === "attention" ? 1 : 0;
  const allowanceAttention = allowance.status === "attention" ? 1 : 0;
  return {
    status: attention + allowanceAttention > 0 ? "attention" : "clear",
    lines,
    attention: attention + allowanceAttention,
  };
}

type Env = Record<string, string | undefined>;

export type StatusConfig = { url: URL; host: string; database: string; period: string };

export function configureStatus(env: Env, args: string[]): StatusConfig {
  // Both checks share the same target rules; reuse them rather than restating.
  const allowance = configureAllowances(env, args);
  const runHealth = configureRunHealth(env, args);
  if (allowance.url.href !== runHealth.url.href) throw new Error("configuration");
  return { url: allowance.url, host: allowance.host, database: allowance.database, period: allowance.period };
}

export async function runStatus(
  config: StatusConfig,
  deps: {
    runHealth?: (config: { url: URL; host: string; database: string }) => Promise<RunHealth>;
    allowance?: (config: { url: URL; host: string; database: string; period: string }) => Promise<AllowanceHealth>;
  } = {},
): Promise<StatusVerdict> {
  const runHealth = deps.runHealth ?? (input => runRunHealthCheck(input));
  const allowance = deps.allowance ?? (input => runAllowanceCheck(input));
  const [health, usage] = await Promise.all([
    runHealth({ url: config.url, host: config.host, database: config.database }),
    allowance(config),
  ]);
  return combineStatus(health, usage);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = configureStatus(process.env, process.argv.slice(2));
    const verdict = await runStatus(config);
    console.log(`Status for ${config.host}/${config.database} in ${config.period}: ${verdict.status}`);
    for (const line of verdict.lines) console.log(`  ${line}`);
    process.exitCode = exitCodeFor(verdict.status);
  } catch {
    console.error(
      "Usage: OPS status --host <db-host> --database <db-name> --period YYYY-MM with DATABASE_URL set. Nothing was written.",
    );
    process.exitCode = 2;
  }
}
