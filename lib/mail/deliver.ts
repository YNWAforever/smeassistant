import "server-only";

import { pauseState, logPauseRefusal } from "@/lib/budgets/pause";
import type { Locale } from "@/lib/locale";
import type { ClaimedRow, MailOutboxRepository } from "@/lib/repositories/mail-outbox";

import { mailAvailability, parseRecipientAllowlist } from "./availability";
import { BATCH_SIZE, EXPIRY_HOURS, decideRecipient, retryDelayMinutes } from "./decide";
import { renderScanMail, renderWeeklyTaskMail } from "./templates";
import { createMailTransport, type MailMessage, type MailTransport } from "./transport";
import { UNSUBSCRIBE_TTL_MS, signUnsubscribeToken } from "./unsubscribe-token";
import { assertExecutionBudget, currentExecutionBudget, settleWithinReserve, type ExecutionBudget } from "@/lib/jobs/execution-budget";

/**
 * The cron tick's mail-delivery step (docs/superpowers/specs/2026-09-27-
 * mail-outbox-design.md §4). Claims up to BATCH_SIZE due rows, re-checks
 * every fact that could have changed since enqueue (Review Focus 1: a member
 * who unsubscribed or was removed between enqueue and this tick must never
 * be sent to), and sends what is still eligible through the injected
 * transport. One row's own outcome -- a normal held/sent/retry/dead result,
 * or an unexpected exception thrown while processing it (a rejected
 * `sendFacts`/`finish`/`transport.send`) -- never fails the tick or the rows
 * after it: an exception is caught per row and finishes that row `retry` or
 * `dead` just like an ordinary send failure would.
 */
export interface DeliverMailDeps {
  repo: MailOutboxRepository;
  /** Defaults to `createMailTransport(env)` -- tests always inject their own fake, never the real driver. */
  transport?: MailTransport;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  budget?: ExecutionBudget;
}

export interface DeliverMailSummary {
  sent: number;
  retried: number;
  held: number;
  dead: number;
  expired: number;
  paused: boolean;
  deferred: boolean;
}

/** Mirrors the shape enqueueScanMail (./enqueue.ts) writes into mail_outbox.payload. */
interface ScanMailPayload {
  businessName: string;
  regressedCount: number | null;
  workspacePath: string | null;
}

/** Mirrors the shape the weekly task enqueue writes; the row itself carries no scan job. */
interface WeeklyTaskPayload {
  businessName: string;
  taskTitle: string;
  taskPath: string;
  weekLabel: string;
}

function payloadOf(row: ClaimedRow): ScanMailPayload {
  const payload = row.payload as Partial<ScanMailPayload> | null;
  return {
    businessName: typeof payload?.businessName === "string" ? payload.businessName : "",
    regressedCount: typeof payload?.regressedCount === "number" ? payload.regressedCount : null,
    workspacePath: typeof payload?.workspacePath === "string" ? payload.workspacePath : null,
  };
}

function weeklyPayloadOf(row: ClaimedRow): WeeklyTaskPayload {
  const payload = row.payload as Partial<WeeklyTaskPayload> | null;
  return {
    businessName: typeof payload?.businessName === "string" ? payload.businessName : "",
    taskTitle: typeof payload?.taskTitle === "string" ? payload.taskTitle : "",
    taskPath: typeof payload?.taskPath === "string" ? payload.taskPath : "",
    weekLabel: typeof payload?.weekLabel === "string" ? payload.weekLabel : "",
  };
}

/**
 * A weekly row expires at its own `expires_at` (the end of its week), because
 * an invitation to do this week's task is worthless next week. Scan mail keeps
 * the fixed window from its creation time.
 */
function isExpired(row: ClaimedRow, now: Date): boolean {
  const deadline = row.expires_at ? row.expires_at.getTime() : row.created_at.getTime() + EXPIRY_HOURS * 60 * 60 * 1000;
  return now.getTime() > deadline;
}

/**
 * A `finish` that returns false means this row's lease was reclaimed by
 * another tick between our claim and our attempt to finish it (Review Focus
 * 4) -- the new holder's own result is authoritative, so this outcome is
 * simply dropped: not counted as sent/retried/held/dead/expired, and logged
 * by category + row id only, never the address this row carries.
 */
function logLeaseLost(id: string): void {
  console.warn("[mail] lease_lost", { category: "mail_lease_lost", id });
}

async function deliverOne(
  row: ClaimedRow,
  ctx: { repo: MailOutboxRepository; transport: MailTransport; env: Record<string, string | undefined>; now: Date; budget?: ExecutionBudget; attempted: boolean },
  summary: DeliverMailSummary,
): Promise<void> {
  const { repo, transport, env, now } = ctx;
  assertExecutionBudget(ctx.budget);

  if (isExpired(row, now)) {
    const finished = await repo.finish(row.id, row.lease_token, { state: "expired" });
    if (finished) summary.expired += 1;
    else logLeaseLost(row.id);
    return;
  }

  // Re-decide from facts read *now*, not the facts enqueue saw: a member can
  // unsubscribe or be removed at any point between enqueue and this tick.
  const facts = await repo.sendFacts(row);
  const decision = decideRecipient(facts, {
    availability: mailAvailability(env),
    allowlist: parseRecipientAllowlist(env.MAIL_RECIPIENT_ALLOWLIST),
  });

  if (decision.state === "held") {
    const finished = await repo.finish(row.id, row.lease_token, { state: "held", reason: decision.reason });
    if (finished) summary.held += 1;
    else logLeaseLost(row.id);
    return;
  }

  // decideRecipient only returns "queued" once facts.address is non-null
  // (the no_address check runs first), but that invariant lives in another
  // module -- guard here rather than asserting it away.
  const address = facts.address;
  if (!address) {
    const finished = await repo.finish(row.id, row.lease_token, { state: "held", reason: "no_address" });
    if (finished) summary.held += 1;
    else logLeaseLost(row.id);
    return;
  }

  // mailAvailability(env).open is guaranteed true here (decideRecipient would
  // otherwise have held mail_unapproved above), so APP_ORIGIN and
  // MAIL_UNSUBSCRIBE_SECRET are both non-blank and the secret is long enough.
  // `.origin` (never the raw trimmed string) drops any trailing slash or path
  // a misconfigured APP_ORIGIN might carry, so every mailed URL below is
  // built from a bare `scheme://host[:port]` and never doubles a slash.
  const appOrigin = new URL(env.APP_ORIGIN!.trim()).origin;
  // Derived from the row's own created_at, not the current send time: the
  // token (and therefore the whole message -- see dedupeKey below) must stay
  // byte-identical across every attempt at this row, or a provider-side
  // Idempotency-Key replay check sees the same key with a different body and
  // rejects the retry instead of returning the first attempt's result.
  const token = encodeURIComponent(
    signUnsubscribeToken(
      { userId: row.user_id, workspaceId: row.workspace_id, kind: row.kind, expiresAt: row.created_at.getTime() + UNSUBSCRIBE_TTL_MS },
      env.MAIL_UNSUBSCRIBE_SECRET!.trim(),
    ),
  );
  // Every page route is locale-prefixed, and the payload path is not, so the
  // row's own locale goes in front -- the same locale the message is rendered
  // in and the unsubscribe page uses.
  const unsubscribeUrl = `${appOrigin}/${row.locale}/unsubscribe?token=${token}`;

  // Phase 21: the weekly task email has its own payload and its own link (the
  // one action it names). Scan mail keeps the workspace link it always had.
  let rendered;
  if (row.kind === "weekly_task") {
    const weekly = weeklyPayloadOf(row);
    const taskUrl = weekly.taskPath ? `${appOrigin}/${row.locale}${weekly.taskPath}` : `${appOrigin}/${row.locale}`;
    rendered = renderWeeklyTaskMail(row.locale as Locale, {
      businessName: weekly.businessName,
      taskTitle: weekly.taskTitle,
      taskUrl,
      weekLabel: weekly.weekLabel,
      unsubscribeUrl,
    });
  } else {
    const payload = payloadOf(row);
    const workspaceUrl = payload.workspacePath
      ? `${appOrigin}/${row.locale}${payload.workspacePath}`
      : `${appOrigin}/${row.locale}`;
    rendered = renderScanMail(row.kind, row.locale as Locale, {
      businessName: payload.businessName,
      regressedCount: payload.regressedCount,
      workspaceUrl,
      unsubscribeUrl,
    });
  }

  // Every field here is a pure function of the row (payload, locale, kind,
  // created_at) and env -- nothing here reads `now` -- so two attempts at
  // the same row before it moves off `sending` produce an identical message,
  // and therefore a safe replay of the same Idempotency-Key.
  const message: MailMessage = {
    to: address,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html,
    dedupeKey: row.id,
    headers: {
      "List-Unsubscribe": `<${appOrigin}/api/mail/unsubscribe?token=${token}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };

  assertExecutionBudget(ctx.budget);
  ctx.attempted=true;
  const result = await transport.send(message,{budget:ctx.budget});

  if (result.status === "not_configured") {
    const finished = await repo.finish(row.id, row.lease_token, { state: "held", reason: "mail_unapproved" });
    if (finished) summary.held += 1;
    else logLeaseLost(row.id);
    return;
  }

  // "queued" exists in the transport's vocabulary for a future asynchronous
  // driver; treated as accepted only when it actually carries a provider id,
  // exactly like "accepted_by_provider" -- otherwise there is nothing to
  // retry a delivery lookup with later, so it is a failure like any other.
  if ((result.status === "accepted_by_provider" || result.status === "queued") && result.providerMessageId) {
    const finished = await repo.finish(row.id, row.lease_token, {
      state: "sent",
      providerMessageId: result.providerMessageId,
      toAddress: address,
    });
    if (finished) summary.sent += 1;
    else logLeaseLost(row.id);
    return;
  }

  const error =
    result.status === "queued" && !result.providerMessageId
      ? "provider_response_missing_id"
      : (result.error ?? "unknown_error");
  const delayMinutes = retryDelayMinutes(row.attempts);
  if (delayMinutes === null) {
    const finished = await repo.finish(row.id, row.lease_token, { state: "dead", error });
    if (finished) summary.dead += 1;
    else logLeaseLost(row.id);
    return;
  }

  const nextAttemptAt = new Date(now.getTime() + delayMinutes * 60_000);
  const finished = await repo.finish(row.id, row.lease_token, { state: "retry", nextAttemptAt, error });
  if (finished) summary.retried += 1;
  else logLeaseLost(row.id);
}

/**
 * Recovers from an exception thrown while processing one row (a rejected
 * `sendFacts`/`finish`/`transport.send` -- not an ordinary send failure,
 * which `deliverOne` already turns into a normal `retry`/`dead` outcome).
 * Treated exactly like a `failed` transport result: retried by the usual
 * backoff schedule, or dead once attempts are exhausted. If even this
 * recovery finish throws (e.g. the same outage that caused the original
 * exception), the row is left as `sending` for a later tick's lease reclaim
 * to pick up -- this function never lets a row's own trouble escape and
 * abort the rest of the batch.
 */
async function recoverFromException(
  row: ClaimedRow,
  ctx: { repo: MailOutboxRepository; now: Date },
  summary: DeliverMailSummary,
): Promise<void> {
  console.error("[mail] deliver_exception", { category: "mail_deliver_exception", id: row.id });
  const error = "deliver_exception";
  try {
    const delayMinutes = retryDelayMinutes(row.attempts);
    if (delayMinutes === null) {
      const finished = await ctx.repo.finish(row.id, row.lease_token, { state: "dead", error });
      if (finished) summary.dead += 1;
      else logLeaseLost(row.id);
      return;
    }
    const nextAttemptAt = new Date(ctx.now.getTime() + delayMinutes * 60_000);
    const finished = await ctx.repo.finish(row.id, row.lease_token, { state: "retry", nextAttemptAt, error });
    if (finished) summary.retried += 1;
    else logLeaseLost(row.id);
  } catch {
    // The lease will simply expire and be reclaimed by a later tick.
  }
}

export async function deliverMail(deps: DeliverMailDeps): Promise<DeliverMailSummary> {
  const env = deps.env ?? process.env;
  const summary: DeliverMailSummary = { sent: 0, retried: 0, held: 0, dead: 0, expired: 0, paused: false, deferred: false };

  if (pauseState(env).mail) {
    logPauseRefusal("mail_send");
    summary.paused = true;
    return summary;
  }

  const now = deps.now ?? (() => new Date());
  const budget=deps.budget ?? currentExecutionBudget();
  const transport = deps.transport ?? createMailTransport(env);
  // Wrap only settlement, never a new claim or provider call, in the five-second reserve.
  const repo: MailOutboxRepository = {...deps.repo,finish:(...args)=>settleWithinReserve(budget,()=>deps.repo.finish(...args))};
  for (let i=0;i<BATCH_SIZE;i++) {
    if(budget && (budget.remainingMs()<=0 || budget.signal.aborted)){summary.deferred=true;break;}
    const [row]=await repo.claimDue(now(),1);
    if(!row)break;
    const ctx={repo,transport,env,now:now(),budget,attempted:false};
    try {
      await deliverOne(row,ctx,summary);
    } catch {
      if(budget && (budget.remainingMs()<=0 || budget.signal.aborted)) {
        summary.deferred=true;
        if(!ctx.attempted)try{await settleWithinReserve(budget,()=>deps.repo.deferUnattempted(row.id,row.lease_token));}catch{/* CAS lease expiry is the fallback if compensation cannot commit. */}
        else await recoverFromException(row,{repo,now:now()},summary);
        break;
      }
      await recoverFromException(row,{repo,now:now()},summary);
    }
  }
  return summary;
}
