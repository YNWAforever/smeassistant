import { faqJsonld } from "./agents/faq-jsonld";
import { gbpPost } from "./agents/gbp-post";
import { igBio } from "./agents/ig-bio";
import { localSeoBrief } from "./agents/local-seo-brief";
import { menuTranslation } from "./agents/menu-translation";
import { photoBrief } from "./agents/photo-brief";
import { promotionCopy } from "./agents/promotion-copy";
import { reviewReply } from "./agents/review-reply";
import { reviewRequest } from "./agents/review-request";
import { socialPost } from "./agents/social-post";
import { validationPlan } from "./agents/validation-plan";
import { websiteBasics } from "./agents/website-basics";
import type { AgentDefinition, AgentKey } from "./schema";

export { composePrompt, defineAgent, type AgentSpec } from "./prompt";
export { agentOutputSchema, parseAgentOutput } from "./schema";
export type { AgentContext, AgentDefinition, AgentKey, AgentOutput, SampledReview } from "./schema";
export { GUARDRAILS, OUTPUT_KEYS } from "./guardrails";
export { computeCostUsd } from "./cost-model";

/** CLAUDE.md §3.7 / Phase 4 item 1: Live agents and Beta agents, keyed as templates name them. */
export const AGENTS: Record<AgentKey, AgentDefinition> = {
  review_reply: reviewReply,
  review_request: reviewRequest,
  social_post: socialPost,
  ig_bio: igBio,
  faq_jsonld: faqJsonld,
  website_basics: websiteBasics,
  validation_plan: validationPlan,
  gbp_post: gbpPost,
  photo_brief: photoBrief,
  local_seo_brief: localSeoBrief,
  menu_translation: menuTranslation,
  promotion_copy: promotionCopy,
};

export function isAgentKey(value: unknown): value is AgentKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(AGENTS, value);
}

/** The runtime options §3.7 fixes for every generation call. */
// maxTokens covers reasoning too: the default gateway model (deepseek-v4.1-flash)
// spends output tokens on reasoning_content before the answer. With 1200 a full
// agent prompt exhausted the allowance in reasoning and returned empty content
// (no_model_output) in production; only tokens actually used are billed.
export const AGENT_LLM_OPTIONS = { jsonMode: true, temperature: 0.4, maxTokens: 4000, timeoutMs: 45_000 } as const;

/**
 * Task drafts (lib/workspace/runs.ts) only. 2026-12-11 owner-journey QA: on a
 * production FAQ draft 4000 tokens / 45 s failed both ways -- one attempt timed
 * out (provider_usage_pending), the next came back empty (no_model_output)
 * after ~60 s, its allowance spent on reasoning. 6000 tokens at the observed
 * ~65 tokens/s needs ~90 s, which the 120 s task-run routes allow. Callers on
 * 60 s routes (start preview, assistant) keep AGENT_LLM_OPTIONS.
 */
export const TASK_RUN_LLM_OPTIONS = { ...AGENT_LLM_OPTIONS, maxTokens: 6000, timeoutMs: 90_000 } as const;
