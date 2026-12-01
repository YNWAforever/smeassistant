import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

import { PauseConfigurationError, readPauseConfig } from "../../lib/budgets/pause";
import { mailAvailability, parseRecipientAllowlist } from "../../lib/mail/availability";
import { weeklyTaskMailEnabled } from "../../lib/mail/feature-flags";
import { weeklyExpiresAt, weeklySendDue, weeklyWeekLabel } from "../../lib/mail/weekly-schedule";
import { parseZonedTimestamp } from "../report/week";

type MailMode = { kind: "paused" | "drain-only" } | { kind: "weekly-window"; at: string };
type Env = Record<string, string | undefined>;

export function compareMailScope(approvedList: string, configuredList: string | undefined) {
  const approved = parseRecipientAllowlist(approvedList.replace(/\r\n?|\n/g, ","));
  if (!approved) return { status: "approved_list_empty" };

  const configured = parseRecipientAllowlist(configuredList);
  if (!configured) return { status: "unrestricted", approvedRecipients: approved.size, configuredRecipients: null };

  const missing = [...approved].filter(address => !configured.has(address)).length;
  const extra = [...configured].filter(address => !approved.has(address)).length;
  return {
    status: missing || extra ? "mismatch" : "matches",
    approvedRecipients: approved.size,
    configuredRecipients: configured.size,
    missingApprovedRecipients: missing,
    extraConfiguredRecipients: extra,
  };
}

export function checkMailMode(mode: MailMode, env: Env) {
  const expectedMode = mode.kind;
  const weeklyEnqueueEnabled = weeklyTaskMailEnabled(env);
  let mailPaused: boolean;
  try {
    mailPaused = readPauseConfig(env).mail;
  } catch (error) {
    if (!(error instanceof PauseConfigurationError)) throw error;
    return { status: "invalid_pause_configuration", expectedMode, weeklyEnqueueEnabled, pauseVariable: error.variable };
  }
  const availability = expectedMode === "paused" ? undefined : mailAvailability(env);
  const flags = { expectedMode, mailPaused, weeklyEnqueueEnabled, mailAvailability: availability };
  if (mode.kind === "weekly-window") {
    const instant = new Date(mode.at);
    const enqueueWindowOpen = weeklySendDue(instant);
    const matches = weeklyEnqueueEnabled && !mailPaused && availability?.open === true && enqueueWindowOpen;
    return {
      status: matches ? "matches" : "mode_mismatch",
      ...flags,
      checkedAt: mode.at,
      week: weeklyWeekLabel(instant),
      enqueueWindowOpen,
      weekExpiresAt: weeklyExpiresAt(instant).toISOString(),
    };
  }
  const matches = !weeklyEnqueueEnabled && (mode.kind === "paused" ? mailPaused : !mailPaused && availability?.open === true);
  return { status: matches ? "matches" : "mode_mismatch", ...flags };
}

async function checkMailScope(args: string[], env: Env) {
  const [path, option, kind, timeOption, timeValue] = args;
  const usage = {
    status: "usage",
    help: "Use mail:check-scope <private-approved-list> [--expect paused|drain-only|weekly-window --at <timestamp-with-offset>].",
  };
  if (!path || path.startsWith("--")) return usage;
  let mode: MailMode | undefined;
  if (option === "--expect" && (kind === "paused" || kind === "drain-only") && args.length === 3) {
    mode = { kind };
  } else if (option === "--expect" && kind === "weekly-window" && timeOption === "--at" && args.length === 5) {
    const at = parseZonedTimestamp(timeValue ?? "", 6);
    if (!at) return { status: "invalid_timestamp", help: "Use an ISO timestamp with seconds and Z or an explicit numeric offset." };
    mode = { kind, at };
  } else if (args.length !== 1) {
    return usage;
  }
  let approvedList: string;
  try {
    approvedList = await readFile(path, "utf8");
  } catch {
    return { status: "approved_list_unreadable" };
  }
  const scope = compareMailScope(approvedList, env.MAIL_RECIPIENT_ALLOWLIST);
  return mode && scope.status === "matches" ? { ...scope, ...checkMailMode(mode, env) } : scope;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await checkMailScope(process.argv.slice(2), process.env);
  console.log(JSON.stringify(result));
  if (result.status !== "matches") process.exitCode = 1;
}
