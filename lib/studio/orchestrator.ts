import type { Membership } from "@/lib/auth";
import type { ExecutionBudget } from "@/lib/jobs/execution-budget";
import { AssistantAccessError } from "@/lib/assistant/errors";
import { runLiveAssistant, type LiveRunInput } from "@/lib/assistant/live";
import { fallbackIntentFor } from "@/lib/assistant/templates";
import { AiBudgetRefusal, type AiBudgetDecision } from "@/lib/budgets/ai";
import { copy as appCopy, type PrototypeLocale } from "@/lib/copy";
import type { LLMChatMessage, LLMOutcome, LLMStreamOutcome, LLMUsage } from "@/lib/llm";
import { START_TASK_OBJECTIVE_MAX, type AssistantIntentId, type AssistantNextStep, type DemoAssistantRunResponse, type EvidenceReference } from "@/lib/pocket-assistant/contracts";
import type { PilotAiFailureCategory } from "./pilot-ai";
import { goalTemplateKeys } from "@/lib/workspace/templates";
import { studioText } from "./copy";
import type { StudioBriefingResult } from "./context";
import {
  parseStudioClassification,
  resolveEvidenceCatalogue,
  studioAnswerMessages,
  studioClassificationIntentId,
  studioClassifierMessages,
  studioTurnKind,
  STUDIO_PROMPT_VERSION,
  type StudioClassification,
  type StudioEvidenceContext,
  type StudioTurnKind,
} from "./prompt";
import {
  STUDIO_HISTORY_TURNS,
  STUDIO_MESSAGE_MAX,
  STUDIO_TITLE_GENERATED_MAX,
  type StudioConversation,
  type StudioCitationRef,
  type StudioErrorCode,
  type StudioMessage,
  type StudioMessagePart,
  type StudioMessageRole,
  type StudioStreamEvent,
} from "./types";
import type { StudioTurnRelease } from "./turn-lock";

/**
 * One Studio turn (design §6). Pure dependency injection: the store, the LLM,
 * the live assistant, the budget decision, the clock and the cost read are all
 * passed in, so every branch is unit-testable without a provider, a database or
 * `process.env`.
 *
 * Failure contract:
 *  - Before the user message is persisted (missing/foreign/archived
 *    conversation, busy lock, budget or pause refusal) nothing is written: the
 *    route has not sent SSE headers yet and answers a JSON error.
 *  - After it is persisted the thread must stay continuous: the orchestrator
 *    stores a localized assistant warning message, emits `message` then `done`
 *    and returns `{ ok: false, persisted: true, code }`.
 *  - A failure that occurs before any frame: `{ ok: false, persisted: false }`
 *    and no `done`; the route emits `error` + `done`.
 */

/** A stored message, already mapped to the wire contract by the caller's adapter. */
export interface StudioTurnStore {
  getConversation(args: { workspaceId: string; actorId: string; conversationId: string }): Promise<StudioConversation | null>;
  listMessages?(
    args: { workspaceId: string; actorId: string; conversationId: string; limit?: number; beforeSeq?: number },
  ): Promise<StudioMessage[]>;
  /**
   * Applies the classifier's first-turn title (v1.1). Optional: without it the
   * deterministic first-message title already stored by `appendMessage` stays.
   * `expectedTitle` makes the update conditional, so a manual rename landing
   * between append and classification is never overwritten.
   */
  renameConversation?(args: { workspaceId: string; actorId: string; conversationId: string; title: string; expectedTitle?: string }): Promise<StudioConversation | null>;
  appendMessage(args: StudioAppendMessageInput): Promise<{ message: StudioMessage; conversation: StudioConversation }>;
  reserveAssistantTurn?(args: { workspaceId: string; actorId: string; conversationId: string }): Promise<{ message: StudioMessage; conversation: StudioConversation }>;
  finalizeAssistantTurn?(args: StudioAppendMessageInput & { messageId: string }): Promise<{ message: StudioMessage; conversation: StudioConversation }>;
}

export interface StudioAppendMessageInput {
  workspaceId: string;
  actorId: string;
  conversationId: string;
  role: StudioMessageRole;
  content: string;
  parts: StudioMessagePart[];
  intent?: AssistantIntentId | null;
  model?: string | null;
  promptVersion?: string | null;
  usage?: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null } | null;
  /** Only honoured while the stored conversation title is still empty (first user turn). */
  titleSuggestion?: string;
}

/** The two model calls a turn can make, injected by the route's production wrapper. */
export interface StudioTurnLlm {
  classify(messages: LLMChatMessage[]): Promise<LLMOutcome>;
  answer(messages: LLMChatMessage[], onDelta?: (delta: string) => void): Promise<LLMStreamOutcome>;
}

export type StudioTurnLiveAssistant = (input: LiveRunInput) => Promise<DemoAssistantRunResponse>;

export type StudioTurnEmit = (event: StudioStreamEvent) => void | Promise<void>;

/** Per-turn model spend; any attempted call without complete usage remains unknown, never zero. */
interface TurnUsage {
  attempted: boolean;
  inputTokens: number | null;
  outputTokens: number | null;
}

const NO_PROVIDER_ATTEMPT = new Set(["ai_paused", "ai_budget_reached", "provider_unconfigured"]);

function observeUsage(turn: TurnUsage, usage: LLMUsage | undefined): void {
  turn.attempted = true;
  for (const field of ["inputTokens", "outputTokens"] as const) {
    const tokens = usage?.[field];
    const total = turn[field];
    turn[field] = total !== null && typeof tokens === "number" && Number.isInteger(tokens) && tokens >= 0 && tokens <= 2_147_483_647 - total
      ? total + tokens : null;
  }
}

function recordedUsage(turn: TurnUsage): LLMUsage | null {
  if (!turn.attempted) return null;
  return { inputTokens: turn.inputTokens, outputTokens: turn.outputTokens };
}

export type StudioTurnResult =
  | { ok: true; intent: AssistantIntentId | null; turn: StudioTurnKind; artifact: boolean }
  | { ok: false; code: StudioErrorCode; persisted: boolean; intent?: AssistantIntentId | null; turn?: StudioTurnKind }
  /**
   * The owner pressed Stop. `persisted` is true when a short "stopped" notice
   * was stored (and `message` + `done` emitted) after the user's message; false
   * when nothing was written for this turn, or the notice could not be stored.
   */
  | { ok: false; stopped: true; persisted: boolean; turn?: StudioTurnKind };

export interface StudioTurnInput {
  membership: Membership;
  locale: PrototypeLocale;
  conversationId: string;
  text: string;
  locationId?: string | null;
  db: StudioTurnStore;
  /** `buildStudioBriefing` result: authorised rows and the rendered system block. */
  briefing: StudioBriefingResult;
  /** Workbench items the owner attached to this turn (documents/briefs). */
  evidenceRefs?: StudioCitationRef[];
  /**
   * Re-reads authorised evidence text for the turns being answered. The route
   * injects it so the orchestrator never imports a database or storage module;
   * a failure degrades to a normal grounded answer.
   */
  loadEvidence?: (refs: StudioCitationRef[]) => Promise<StudioEvidenceContext[]>;
  llm: StudioTurnLlm;
  liveAssistant?: StudioTurnLiveAssistant;
  /** Shared route-origin work cutoff; persistence uses the route's reserved lifetime. */
  executionBudget?: ExecutionBudget;
  /**
   * Aborted when the owner presses Stop. The route also folds it into
   * `executionBudget` and the provider budgets, so model work ends at once;
   * this signal tells the orchestrator the cutoff was a stop, not a timeout.
   */
  cancelSignal?: AbortSignal;
  emit: StudioTurnEmit;
  /** The route acquires the advisory lock before SSE; the orchestrator releases it in `finally`. */
  lock?: () => Promise<StudioTurnRelease | null>;
  /** Optional defensive re-check; the route already checked the budget before streaming. */
  budget?: () => Promise<AiBudgetDecision>;
  /** Injected because `computeCostUsd` reads the ambient environment. */
  cost?: (usage: LLMUsage) => number | null;
  model?: string | null;
  now?: () => Date;
}

const HISTORY_MESSAGE_MAX = 600;

function workExpired(input: StudioTurnInput): boolean {
  return Boolean(input.executionBudget && (input.executionBudget.signal.aborted || input.executionBudget.remainingMs() <= 0));
}

function stopRequested(input: StudioTurnInput): boolean {
  return Boolean(input.cancelSignal?.aborted);
}

function budgetCode(decision: Extract<AiBudgetDecision, { allowed: false }>): StudioErrorCode {
  switch (decision.scope) {
    case "ai_paused":
      return "ai_paused";
    case "ai_usage_unknown":
      return "ai_unavailable";
    default:
      return "ai_budget_reached";
  }
}

/** Map transport diagnostics to a specific owner notice. Unknown transport failures stay generic. */
function llmFailureCode(code: string, providerFailure?: PilotAiFailureCategory): StudioErrorCode {
  if (code === "ai_accounting_pending" && providerFailure) {
    switch (providerFailure) {
      case "allowance_exhausted": return "ai_allowance_exhausted";
      case "rate_limited": return "ai_rate_limited";
      case "configuration": return "ai_configuration";
      case "provider_unavailable": return "ai_unavailable";
    }
  }
  if (code === "ai_paused" || code === "ai_budget_reached" || code === "ai_accounting_pending") return code;
  return "ai_unavailable";
}

function isPilotBlockCode(code: string): code is "ai_paused" | "ai_budget_reached" | "ai_accounting_pending" {
  return code === "ai_paused" || code === "ai_budget_reached" || code === "ai_accounting_pending";
}

function isMissingConversation(error: unknown): boolean {
  if (error instanceof Error) {
    return error.message === "studio_conversation_not_found"
      || error.name === "StudioConversationNotFoundError"
      || error.name === "StudioConversationMissingError";
  }
  return false;
}

/**
 * A turn can lose the race it passed its own pre-checks against: another
 * request archives the conversation between the route's read and this append.
 * The repository's typed errors are recognised by their stable name/message so
 * the orchestrator stays free of a database import.
 */
function appendFailureCode(error: unknown): StudioErrorCode | null {
  if (!(error instanceof Error)) return null;
  if (isMissingConversation(error)) return "not_found";
  if (error.message === "studio_conversation_archived" || error.name === "StudioConversationArchivedError") return "archived";
  return null;
}

function titleSuggestion(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.slice(0, STUDIO_TITLE_GENERATED_MAX);
}

function historyOf(messages: StudioMessage[]): Array<{ role: "user" | "assistant"; content: string }> {
  return messages
    .filter((message) => message.role === "user" || message.role === "assistant")
    .slice(-STUDIO_HISTORY_TURNS)
    .map((message) => ({
      role: message.role,
      content: message.content.length > HISTORY_MESSAGE_MAX ? `${message.content.slice(0, HISTORY_MESSAGE_MAX)}…` : message.content,
    }));
}

/** Collects delta emissions so they keep their order before the finishing frame. */
function createEmitter(emit: StudioTurnEmit) {
  const pending: Array<Promise<void>> = [];
  return {
    async send(event: StudioStreamEvent): Promise<void> {
      await emit(event);
    },
    sendDelta(text: string): void {
      const result = emit({ type: "delta", text });
      if (result && typeof (result as Promise<void>).then === "function") pending.push(result as Promise<void>);
    },
    async flush(): Promise<void> {
      while (pending.length) await pending.shift();
    },
  };
}

export async function runStudioTurn(input: StudioTurnInput): Promise<StudioTurnResult> {
  const { membership, locale, conversationId, db, briefing } = input;
  const workspaceId = membership.workspaceId;
  const actorId = membership.userId;
  const text = input.text.trim().slice(0, STUDIO_MESSAGE_MAX);
  const generatedTitle = titleSuggestion(text);
  const copy = studioText(locale);
  const emitter = createEmitter(input.emit);
  const cost = (usage: LLMUsage): number | null => (input.cost ? input.cost(usage) : null);
  const usage: TurnUsage = { attempted: false, inputTokens: 0, outputTokens: 0 };

  let release: StudioTurnRelease | null = null;
  if (input.lock) {
    release = await input.lock();
    if (!release) return { ok: false, code: "conversation_busy", persisted: false };
  }

  try {
    // Nothing has been written yet: a stop here leaves no trace of the turn.
    if (stopRequested(input)) return { ok: false, stopped: true, persisted: false };
    if (workExpired(input)) return { ok: false, code: "unavailable", persisted: false };
    if (input.budget) {
      const decision = await input.budget();
      if (!decision.allowed) return { ok: false, code: budgetCode(decision), persisted: false };
    }

    const conversation = await db.getConversation({ workspaceId, actorId, conversationId });
    if (!conversation) return { ok: false, code: "not_found", persisted: false };
    if (conversation.status !== "active") return { ok: false, code: "archived", persisted: false };
    // A conversation that already has a title (created with one, renamed, or
    // imported) keeps it: the classifier title is only for the first message of
    // an untitled thread, even if it happens to equal the generated title.
    const untitledBeforeTurn = conversation.title === "";

    // History is read before the new turn is appended so the model sees the
    // conversation up to (not including) this message.
    let historyMessages: StudioMessage[] = [];
    if (db.listMessages) {
      try {
        historyMessages = await db.listMessages({ workspaceId, actorId, conversationId, limit: STUDIO_HISTORY_TURNS });
      } catch {
        // A history read failure is not worth failing a turn the owner just
        // asked for; the briefing alone still grounds the answer.
        historyMessages = [];
      }
    }
    const history = historyOf(historyMessages);
    // Documents and search briefs attached to an earlier turn are re-read from
    // the same authorised scope each turn, so a revoked item cannot be replayed
    // from the thread.
    const evidenceRefs = new Map<string, StudioCitationRef>();
    const refKey = (ref: StudioCitationRef): string =>
      ref.source === "document" ? `document:${ref.documentVersionId}` : `search_brief:${ref.searchBriefId}`;
    // The evidence attached to the turn being answered is what the owner just
    // chose; load it before older thread citations so the 8-reference budget
    // cannot push the current evidence out of the model's grounding.
    for (const ref of input.evidenceRefs ?? []) evidenceRefs.set(refKey(ref), ref);
    for (const message of historyMessages) {
      for (const part of message.parts) {
        if (part.kind !== "citation") continue;
        for (const ref of part.refs) if (!evidenceRefs.has(refKey(ref))) evidenceRefs.set(refKey(ref), ref);
      }
    }
    const priorityEvidenceIds = [...new Set((input.evidenceRefs ?? []).map(refKey))];
    const evidenceToLoad = [...evidenceRefs.values()].slice(0, 8);
    let documents: StudioEvidenceContext[] = [];
    if (input.loadEvidence && evidenceToLoad.length) {
      try { documents = await input.loadEvidence(evidenceToLoad); } catch { documents = []; }
    }

    await emitter.send({ type: "status", stage: "reading" });

    const userParts: StudioMessagePart[] = [{ kind: "text", text }];
    if (input.evidenceRefs?.length) userParts.push({ kind: "citation", refs: input.evidenceRefs });

    if (stopRequested(input)) return { ok: false, stopped: true, persisted: false };
    if (workExpired(input)) return { ok: false, code: "unavailable", persisted: false };
    let userMessage: StudioMessage;
    try {
      userMessage = (await db.appendMessage({
        workspaceId,
        actorId,
        conversationId,
        role: "user",
        content: text,
        parts: userParts,
        titleSuggestion: generatedTitle,
      })).message;
    } catch (error) {
      const code = appendFailureCode(error);
      if (code) return { ok: false, code, persisted: false };
      throw error;
    }
    await emitter.send({ type: "user", message: userMessage });

    let pendingAssistantId: string | null = null;
    if (db.reserveAssistantTurn) {
      try {
        pendingAssistantId = (await db.reserveAssistantTurn({ workspaceId, actorId, conversationId })).message.id;
      } catch (error) {
        const code = appendFailureCode(error);
        if (code) return { ok: false, code, persisted: true };
        return { ok: false, code: "unavailable", persisted: true };
      }
    }

    const allowedActionIds = briefing.briefing.openActions.map((action) => action.id);
    const allowedVersionIds = briefing.briefing.waitingVersions.map((version) => version.id);
    const allowedEvidenceIds = briefing.evidenceCatalogue.map((entry) => entry.id);
    // A viewer cannot create a task, so Kinnso never offers them one.
    const allowedTemplateKeys = input.membership.role === "viewer" ? [] : goalTemplateKeys();
    const allowlist = { allowedEvidenceIds, allowedActionIds, allowedVersionIds, allowedTemplateKeys };
    const evidenceById = new Map<string, EvidenceReference>(briefing.evidenceCatalogue.map((entry) => [entry.id, entry.ref]));

    let classification: StudioClassification = { intent: "answer", evidenceIds: [], nextStep: null };
    const firstTurn = history.length === 0;
    const classifierMessages = studioClassifierMessages({
      locale,
      systemBriefing: briefing.systemBriefing,
      message: text,
      allowedEvidenceIds,
      allowedActions: briefing.briefing.openActions.map((action) => ({
        id: action.id,
        title: action.title,
        state: action.state,
        // The owner-facing questions, so no model output can echo internal keys.
        missingInputs: action.missingInputQuestions,
      })),
      allowedVersions: briefing.briefing.waitingVersions.map((version) => ({ id: version.id, actionId: version.actionId, versionNo: version.versionNo })),
      allowedTaskTypes: allowedTemplateKeys.map((key) => ({ key, label: appCopy[locale].workspace.templates[key].title })),
      firstTurn,
    });
    // The classifier is a small best-effort JSON call; a transient provider
    // failure must not silently lose the conversation title/intent. Retry once
    // before the documented grounded-answer fallback.
    let classifierOutcome: Awaited<ReturnType<StudioTurnLlm["classify"]>> | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      if (workExpired(input)) break;
      try {
        classifierOutcome = await input.llm.classify(classifierMessages);
      } catch {
        observeUsage(usage, undefined);
        classifierOutcome = null;
      }
      if (classifierOutcome?.ok) observeUsage(usage, classifierOutcome.result.usage);
      else if (classifierOutcome && !NO_PROVIDER_ATTEMPT.has(classifierOutcome.code)) observeUsage(usage, classifierOutcome.usage);
      if (classifierOutcome?.ok) break;
      if (classifierOutcome && classifierOutcome.retryable === false) break;
    }
    const common = { input, emitter, db, conversationId, workspaceId, actorId, locale, evidenceById, cost, usage, copy, pendingAssistantId };
    if (classifierOutcome && !classifierOutcome.ok && (isPilotBlockCode(classifierOutcome.code) || classifierOutcome.usagePending)) {
      const code: StudioErrorCode = llmFailureCode(classifierOutcome.code, classifierOutcome.providerFailure);
      const notice = copy.errors[code];
      const content = `${copy.notices.failed}\n\n${notice}`;
      return await persistAndEmit(
        common,
        {
          content,
          parts: [{ kind: "text", text: content }, { kind: "warning", code, text: notice }],
          intent: null,
        },
        { ok: false, code, turn: "chat" },
      );
    }
    if (classifierOutcome?.ok) classification = withStartTaskObjective(parseStudioClassification(classifierOutcome.result.text, allowlist), text);

    // v1.1: the first turn may name the conversation. This is cosmetic and must
    // never fail the turn; the deterministic first-message title is the fallback.
    // Only an untitled thread is eligible, and the rename is additionally
    // conditional on that deterministic title still being stored, so a manual
    // rename that races the classifier is preserved.
    if (firstTurn && untitledBeforeTurn && classification.title && db.renameConversation) {
      try {
        await db.renameConversation({ workspaceId, actorId, conversationId, title: classification.title, expectedTitle: generatedTitle });
      } catch {
        // Keep the deterministic title.
      }
    }

    if (stopRequested(input)) return await persistStopped(common, studioTurnKind(classification));

    if (classification.intent === "answer") {
      return await executeAnswer({
        ...common, text, history, documents, priorityEvidenceIds, classification,
      });
    }
    return await executeLive({ ...common, classification });
  } finally {
    if (release) await release();
  }
}

interface ExecuteCommon {
  input: StudioTurnInput;
  emitter: ReturnType<typeof createEmitter>;
  db: StudioTurnStore;
  conversationId: string;
  workspaceId: string;
  actorId: string;
  locale: PrototypeLocale;
  evidenceById: Map<string, EvidenceReference>;
  cost: (usage: LLMUsage) => number | null;
  usage: TurnUsage;
  copy: ReturnType<typeof studioText>;
  pendingAssistantId: string | null;
}

function evidencePart(classification: Extract<StudioClassification, { evidenceIds: string[] }>, evidenceById: Map<string, EvidenceReference>): StudioMessagePart[] {
  const refs = resolveEvidenceCatalogue(classification.evidenceIds, Object.fromEntries(evidenceById));
  return refs.length ? [{ kind: "evidence", refs }] : [];
}

/**
 * A start_task step carries the owner's own message as the goal it will
 * prefill. The model only names the task type; it never writes the goal.
 */
export function withStartTaskObjective(classification: StudioClassification, ownerMessage: string): StudioClassification {
  const step = classification.nextStep;
  if (step?.kind !== "start_task") return classification;
  const objective = ownerMessage.trim().slice(0, START_TASK_OBJECTIVE_MAX);
  const nextStep: AssistantNextStep = objective ? { ...step, objective } : step;
  return { ...classification, nextStep };
}

function nextStepPart(classification: StudioClassification): StudioMessagePart[] {
  return classification.nextStep ? [{ kind: "next_step", step: classification.nextStep }] : [];
}

/** Persist the assistant message and emit the closing frames; returns the result. */
async function persistAndEmit(
  common: ExecuteCommon,
  message: { content: string; parts: StudioMessagePart[]; intent: AssistantIntentId | null },
  outcome:
    | { ok: true; intent: AssistantIntentId | null; turn: StudioTurnKind; artifact: boolean }
    | { ok: false; code: StudioErrorCode; turn: StudioTurnKind }
    | { ok: false; stopped: true; turn: StudioTurnKind },
): Promise<StudioTurnResult> {
  const { input, emitter, db, conversationId, workspaceId, actorId } = common;
  await emitter.flush();
  await emitter.send({ type: "status", stage: "finishing" });
  let stored: { message: StudioMessage; conversation: StudioConversation };
  const turnUsage = recordedUsage(common.usage);
  const payload = {
    workspaceId,
    actorId,
    conversationId,
    role: "assistant" as const,
    content: message.content,
    parts: message.parts,
    intent: message.intent,
    model: input.model ?? null,
    promptVersion: STUDIO_PROMPT_VERSION,
    usage: turnUsage
      ? { ...turnUsage, costUsd: turnUsage.inputTokens === null || turnUsage.outputTokens === null ? null : common.cost(turnUsage) }
      : { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  };
  try {
    const write = () => common.pendingAssistantId && db.finalizeAssistantTurn
      ? db.finalizeAssistantTurn({ ...payload, messageId: common.pendingAssistantId })
      : db.appendMessage(payload);
    try {
      stored = await write();
    } catch (error) {
      if (!common.pendingAssistantId || !db.finalizeAssistantTurn) throw error;
      stored = await write();
    }
  } catch (error) {
    if (common.pendingAssistantId && db.finalizeAssistantTurn) {
      const notice = "The answer was interrupted before it could be saved.";
      try {
        stored = await db.finalizeAssistantTurn({
          ...payload,
          messageId: common.pendingAssistantId,
          content: notice,
          parts: [{ kind: "text", text: notice }, { kind: "warning", code: "stream_interrupted", text: notice }],
        });
        await emitter.send({ type: "message", message: stored.message, conversation: stored.conversation });
        await emitter.send({ type: "done" });
        return { ok: false, code: "unavailable", persisted: true, intent: message.intent, turn: outcome.turn };
      } catch {
        void error;
      }
    }
    void error;
    if ("stopped" in outcome) return { ok: false, stopped: true, persisted: false, turn: outcome.turn };
    return { ok: false, code: "unavailable", persisted: false };
  }
  await emitter.send({ type: "message", message: stored.message, conversation: stored.conversation });
  await emitter.send({ type: "done" });
  if (outcome.ok) return { ok: true, intent: outcome.intent, turn: outcome.turn, artifact: outcome.artifact };
  if ("stopped" in outcome) return { ok: false, stopped: true, persisted: true, turn: outcome.turn };
  return { ok: false, code: outcome.code, persisted: true, intent: message.intent, turn: outcome.turn };
}

/**
 * The owner stopped the turn after their message was stored. Keep the thread
 * continuous with one short, honest notice instead of the reply: no partial
 * text, no draft, no evidence. Tokens the provider already used are recorded
 * on the notice so cost accounting stays complete; nothing more is spent.
 */
async function persistStopped(
  common: ExecuteCommon,
  turn: StudioTurnKind,
): Promise<StudioTurnResult> {
  const notice = common.copy.notices.stopped;
  return persistAndEmit(common, { content: notice, parts: [{ kind: "text", text: notice }], intent: null }, { ok: false, stopped: true, turn });
}

interface AnswerInput extends ExecuteCommon {
  text: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  documents: StudioEvidenceContext[];
  priorityEvidenceIds: string[];
  classification: Extract<StudioClassification, { intent: "answer" }>;
}

async function executeAnswer(args: AnswerInput): Promise<StudioTurnResult> {
  const { input, emitter, classification, evidenceById, copy, locale } = args;
  await emitter.send({ type: "status", stage: "thinking" });
  const messages = studioAnswerMessages({
    locale,
    systemBriefing: input.briefing.systemBriefing,
    history: args.history,
    message: args.text,
    documents: args.documents,
    priorityEvidenceIds: args.priorityEvidenceIds,
  });
  let outcome: LLMStreamOutcome;
  if (workExpired(input)) {
    outcome = { ok: false, code: "timeout", retryable: false };
  } else {
    try {
      outcome = await input.llm.answer(messages, (delta) => emitter.sendDelta(delta));
    } catch {
      observeUsage(args.usage, undefined);
      outcome = { ok: false, code: "network_error", retryable: true };
    }
    if (outcome.ok) observeUsage(args.usage, outcome.result.usage);
    else if (!NO_PROVIDER_ATTEMPT.has(outcome.code)) observeUsage(args.usage, outcome.usage);
  }

  // A stop wins over whatever the aborted stream returned, even a complete
  // answer that raced it: the owner asked for no reply, so none is stored.
  if (stopRequested(input)) return persistStopped(args, "chat");

  if (outcome.ok) {
    const parts: StudioMessagePart[] = [
      { kind: "text", text: outcome.result.text },
      ...evidencePart(classification, evidenceById),
      ...nextStepPart(classification),
    ];
    return persistAndEmit(args, {
      content: outcome.result.text,
      parts,
      intent: null,
    }, { ok: true, intent: null, turn: "chat", artifact: false });
  }

  // Post-persistence provider failure: keep the thread continuous and honest.
  const code = llmFailureCode(outcome.code, outcome.providerFailure);
  const notice = isPilotBlockCode(outcome.code) ? copy.errors[code] : copy.notices.failed;
  const partial = typeof outcome.text === "string" && outcome.text.trim() ? outcome.text.trim() : null;
  const content = partial ? `${partial}\n\n${notice}` : notice;
  const warningCode = outcome.code === "stream_interrupted" ? "stream_interrupted"
    : isPilotBlockCode(outcome.code) ? code : "ai_unavailable";
  const parts: StudioMessagePart[] = [
    { kind: "text", text: content },
    { kind: "warning", code: warningCode, text: notice },
  ];
  return persistAndEmit(args, {
    content,
    parts,
    intent: null,
  }, { ok: false, code, turn: "chat" });
}

interface LiveInput extends ExecuteCommon {
  classification: Exclude<StudioClassification, { intent: "answer" }>;
}

function artifactPart(
  result: DemoAssistantRunResponse,
  classification: Exclude<StudioClassification, { intent: "answer" }>,
  briefing: StudioBriefingResult["briefing"],
): StudioMessagePart | null {
  const output = result.output;
  if (!output) return null;
  const actionId = classification.actionId;
  if (!actionId) return null;
  const actionTitle = briefing.openActions.find((action) => action.id === actionId)?.title ?? output.title;
  return {
    kind: "artifact",
    actionId,
    actionTitle,
    artifactType: output.type,
    title: output.title,
    body: output.body,
    acceptanceCriteria: [...output.acceptanceCriteria],
    ...(output.carousel?.length ? { carousel: output.carousel.map((slide) => ({ heading: slide.heading, detail: slide.detail })) } : {}),
    draftRunId: result.draftRunId ?? null,
    requiresApproval: true,
    revisedFromVersionId: classification.intent === "draft" ? classification.versionId : null,
  };
}

function liveParts(
  result: DemoAssistantRunResponse,
  classification: Exclude<StudioClassification, { intent: "answer" }>,
  briefing: StudioBriefingResult["briefing"],
): StudioMessagePart[] {
  const refs = result.evidenceRefs.slice(0, 4);
  const parts: StudioMessagePart[] = [{ kind: "text", text: result.answer }];
  if (refs.length) parts.push({ kind: "evidence", refs });
  const artifact = artifactPart(result, classification, briefing);
  if (artifact) parts.push(artifact);
  if (result.nextStep) parts.push({ kind: "next_step", step: result.nextStep });
  for (const warning of result.warnings) parts.push({ kind: "warning", code: "assistant_warning", text: warning });
  return parts;
}

/** Build the live-assistant context from the classifier's allowlisted ids only. */
function liveContext(args: LiveInput): LiveRunInput["context"] {
  const { input, classification } = args;
  return {
    workspaceId: input.membership.workspaceId,
    ...(input.locationId ? { locationId: input.locationId } : {}),
    ...(classification.actionId ? { actionId: classification.actionId } : {}),
    ...(classification.versionId ? { versionId: classification.versionId } : {}),
  };
}

async function executeLive(args: LiveInput): Promise<StudioTurnResult> {
  const { input, emitter, classification, copy, locale } = args;
  const live = input.liveAssistant ?? runLiveAssistant;
  if (workExpired(input)) return storedFailure(args, "ai_unavailable", copy.errors.ai_unavailable);
  await emitter.send({ type: "status", stage: "drafting" });

  try {
    const result = await live({
      intentId: classification.intentId,
      surface: "studio",
      locale,
      context: liveContext(args),
      membership: input.membership,
      contextual: true,
      ...(input.executionBudget ? { executionBudget: input.executionBudget } : {}),
    });
    // The live assistant settles its own run and usage when its budget ends;
    // the thread records the stop instead of the answer it returned.
    if (stopRequested(input)) return persistStopped(args, studioTurnKind(classification));
    const parts = liveParts(result, classification, input.briefing.briefing);
    return persistAndEmit(args, {
      content: result.answer,
      parts,
      intent: studioClassificationIntentId(classification),
    }, { ok: true, intent: studioClassificationIntentId(classification), turn: studioTurnKind(classification), artifact: Boolean(result.output) });
  } catch (error) {
    if (stopRequested(input)) return persistStopped(args, studioTurnKind(classification));
    // A viewer asking for a draft: runLiveAssistant's manager floor refused it.
    // Show the deterministic answer for the equivalent explain intent plus the
    // role boundary, so the thread stays useful without granting anything.
    if (error instanceof AssistantAccessError && error.code === "forbidden" && classification.intent === "draft") {
      return await refusalFallback(args);
    }
    if (error instanceof AiBudgetRefusal) {
      const code = error.code === "ai_paused" ? "ai_paused" : error.code === "provider_usage_pending" ? "ai_unavailable" : "ai_budget_reached";
      return storedFailure(args, code, copy.errors[code]);
    }
    if (error instanceof AssistantAccessError) {
      const code: StudioErrorCode = error.code;
      return storedFailure(args, code, copy.errors[code]);
    }
    return storedFailure(args, "unavailable", copy.errors.unavailable);
  }
}

async function refusalFallback(args: LiveInput): Promise<StudioTurnResult> {
  const { input, classification, copy, locale } = args;
  const live = input.liveAssistant ?? runLiveAssistant;
  const classificationDraft = classification as Extract<StudioClassification, { intent: "draft" }>;
  try {
    const fallback = await live({
      intentId: fallbackIntentFor(classificationDraft.intentId),
      surface: "studio",
      locale,
      context: { workspaceId: input.membership.workspaceId, ...(input.locationId ? { locationId: input.locationId } : {}) },
      membership: input.membership,
      contextual: true,
      ...(input.executionBudget ? { executionBudget: input.executionBudget } : {}),
    });
    const notice = copy.notices.viewer;
    const content = `${fallback.answer}\n\n${notice}`;
    const parts: StudioMessagePart[] = [
      { kind: "text", text: content },
      ...(fallback.evidenceRefs.length ? [{ kind: "evidence" as const, refs: fallback.evidenceRefs.slice(0, 4) }] : []),
      { kind: "warning", code: "viewer_draft_refused", text: notice },
    ];
    if (fallback.nextStep) parts.push({ kind: "next_step", step: fallback.nextStep });
    return persistAndEmit(args, { content, parts, intent: null }, {
      ok: false, code: "forbidden", turn: "draft",
    });
  } catch {
    return storedFailure(args, "unavailable", copy.errors.unavailable);
  }
}

/** Persist an assistant warning so a post-persistence failure is visible and retryable. */
async function storedFailure(args: LiveInput, code: StudioErrorCode, notice: string): Promise<StudioTurnResult> {
  if (stopRequested(args.input)) return persistStopped(args, studioTurnKind(args.classification));
  const { copy } = args;
  const content = `${copy.notices.failed}\n\n${notice}`;
  const parts: StudioMessagePart[] = [
    { kind: "text", text: content },
    { kind: "warning", code: code, text: notice },
  ];
  return persistAndEmit(args, { content, parts, intent: null }, {
    ok: false, code, turn: studioTurnKind(args.classification),
  });
}
