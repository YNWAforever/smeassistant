import { RUN_STALE_AFTER_MS } from "../workspace/run-stale";

/**
 * P25.3: operations at 1,000 owners must not depend on someone reading a
 * dashboard. This reduces the two silent failure modes to one verdict:
 * actions that stopped mid-run, and mail that will never be sent.
 */

/** A retry row at or above this attempt count is not routine churn. */
export const MAIL_RETRY_ATTENTION = 3;
/** Queued or retrying mail older than this is wedged, not waiting. */
export const MAIL_WEDGED_AFTER_MS = 24 * 60 * 60 * 1000;

export type MailOutboxRow = {
  state: string;
  attempts: number;
  kind: string;
  updatedAt: Date;
  lastError: string | null;
};

export type ActionRunRow = {
  state: string;
  startedAt: Date | null;
  createdAt: Date;
};

export type RunHealth = {
  status: "clear" | "attention";
  deadMail: number;
  retryingMail: number;
  wedgedMail: number;
  stuckRuns: number;
  oldestDeadMailHours: number | null;
  findings: string[];
};

const WEDGED_MAIL_STATES = new Set(["queued", "sending", "retry"]);
const OPEN_RUN_STATES = new Set(["queued", "running"]);

export function summariseRunHealth(input: { now: Date; mail: MailOutboxRow[]; runs: ActionRunRow[] }): RunHealth {
  const findings: string[] = [];
  const nowMs = input.now.getTime();

  const dead = input.mail.filter(row => row.state === "dead");
  const retrying = input.mail.filter(row => row.state === "retry" && row.attempts >= MAIL_RETRY_ATTENTION);
  const wedged = input.mail.filter(
    row => WEDGED_MAIL_STATES.has(row.state) && nowMs - row.updatedAt.getTime() > MAIL_WEDGED_AFTER_MS,
  );
  const stuck = input.runs.filter(row => {
    if (!OPEN_RUN_STATES.has(row.state)) return false;
    const startedMs = (row.startedAt ?? row.createdAt).getTime();
    return nowMs - startedMs > RUN_STALE_AFTER_MS;
  });

  if (dead.length > 0) {
    const oldest = Math.min(...dead.map(row => row.updatedAt.getTime()));
    findings.push(
      `${dead.length} mail row${dead.length === 1 ? "" : "s"} are dead; oldest ${Math.floor((nowMs - oldest) / 3_600_000)}h ago, first error: ${dead[0]?.lastError ?? "none recorded"}`,
    );
  }
  if (retrying.length > 0) {
    findings.push(`${retrying.length} mail row${retrying.length === 1 ? " is" : "s are"} still retrying at ${MAIL_RETRY_ATTENTION}+ attempts`);
  }
  if (wedged.length > 0) {
    findings.push(`${wedged.length} mail row${wedged.length === 1 ? " has" : "s have"} not moved in over 24h`);
  }
  if (stuck.length > 0) {
    findings.push(`${stuck.length} action run${stuck.length === 1 ? " has" : "s have"} been open longer than the ${Math.round(RUN_STALE_AFTER_MS / 60_000)}-minute reaper threshold`);
  }

  return {
    status: findings.length === 0 ? "clear" : "attention",
    deadMail: dead.length,
    retryingMail: retrying.length,
    wedgedMail: wedged.length,
    stuckRuns: stuck.length,
    oldestDeadMailHours:
      dead.length > 0 ? Math.floor((nowMs - Math.min(...dead.map(row => row.updatedAt.getTime()))) / 3_600_000) : null,
    findings,
  };
}
