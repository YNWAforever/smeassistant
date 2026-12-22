import {
  authorizeActionMutation,
  json,
  localeFrom,
  readJson,
} from "@/app/api/actions/_shared/mutation";
import { logPauseRefusal, pauseState } from "@/lib/budgets/pause";
import { matchesExpectedActor } from "@/lib/workspace/expected-actor";
import { CampaignError, parseCampaignCommand } from "@/lib/studio/campaign-command";
import { studioCampaignEnabled } from "@/lib/studio/flag";
import { RunError, runAgentForAction } from "@/lib/workspace/runs";
import { sendDraftFailedNotice } from "@/lib/workspace/run-notices";
import { after } from "next/server";

/**
 * POST /api/actions/[actionId]/run { agentKey?, inputs? } (CLAUDE.md §3.2.3).
 *
 * Runs inline. The agent loop in lib/workspace/runs.ts is deadline-aware and
 * sized against this value (ROUTE_MAX_DURATION_MS): it reserves finalization
 * time and only starts a retry if enough budget remains, so the terminal state
 * is always persisted. This comment previously claimed two 45 s attempts fit
 * inside 60 s -- they do not, and the overrun stranded runs at 'running'.
 * Keep this number and ROUTE_MAX_DURATION_MS in step.
 */
export const maxDuration = 120;

export async function POST(
  req: Request,
  { params }: { params: Promise<{ actionId: string }> },
) {
  const { actionId } = await params;

  // P3.5d: checked ahead of authorizeActionMutation, which is what consumes
  // the action_run rate limit -- a paused request must never burn it.
  // runAgentForAction's own checkAiBudget still checks this too -- defence
  // in depth against a call reached another way.
  if (pauseState().ai) {
    logPauseRefusal("ai_run");
    return json({ error: "ai_paused" }, 503);
  }

  const auth = await authorizeActionMutation(req, actionId, "action_run");
  if (!auth.ok) return auth.response;

  const body = await readJson(req);
  const agentKey =
    typeof body?.agentKey === "string" ? body.agentKey : undefined;
  const inputs =
    body?.inputs &&
    typeof body.inputs === "object" &&
    !Array.isArray(body.inputs)
      ? (body.inputs as Record<string, unknown>)
      : undefined;

  try {
    const isCampaign = body !== null && "campaign" in body;
    if (isCampaign && !studioCampaignEnabled(auth.scope.workspaceId)) return json({ error: "not_found" }, 404);
    if (isCampaign && Object.keys(body).length !== 1) throw new CampaignError("invalid_campaign");
    const command = isCampaign ? { campaign: parseCampaignCommand(body.campaign) } : { agentKey, inputs };
    if (isCampaign && !matchesExpectedActor(req, auth.user.id, true)) return json({ error: "actor_changed" }, 403);
    const result = await runAgentForAction(auth.repository, {
      actionId,
      actorId: auth.user.id,
      membership: auth.membership,
      ...command,
      locale: localeFrom(req, body),
      ipHash: auth.ipHash,
      deferUsageSettlement: work => after(() => work.then(() => undefined)),
    });
    if (result.state === "failed" && !result.replayed) {
      await sendDraftFailedNotice({ workspaceId: auth.scope.workspaceId, actionId, userId: auth.user.id });
    }
    return json(result);
  } catch (error) {
    if (error instanceof CampaignError) return json({ error: error.code }, error.status);
    if (error instanceof RunError) {
      if (error.code === "forbidden") return json({ error: "forbidden" }, 403);
      if (error.code === "ai_paused") return json({ error: "ai_paused" }, 503);
      if (error.code === "provider_unconfigured") return json({ error: "provider_unconfigured" }, 503);
      if (error.code === "ai_budget_reached") return json({ error: "ai_budget_reached" }, 429);
      if (error.code === "ai_accounting_pending") return json({ error: "ai_accounting_pending" }, 503);
      // F-14: another run for this action is still live; nothing was charged.
      if (error.code === "run_in_progress") return json({ error: "run_in_progress" }, 409);
      if (error.code === "provider_usage_pending") return json({ error: "provider_usage_pending" }, 409);
      return json(
        {
          error:
            error.code === "action_not_found"
              ? "not_found"
              : "agent_unavailable",
        },
        error.code === "action_not_found" ? 404 : 409,
      );
    }
    console.error("[api/actions/run] failed", {
      category: "action_run_route_failed",
    });
    return json({ error: "unavailable" }, 503);
  }
}
