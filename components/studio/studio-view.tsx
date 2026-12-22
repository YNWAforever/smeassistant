"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowLeft, Download, FileText, Menu, MoreHorizontal, PanelRight, Plus, Share2 } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition } from "react"

import { Button } from "@/components/ui/button"
import { useIsMobile } from "@/hooks/use-mobile"
import type { PrototypeLocale } from "@/lib/copy"
import type { StudioCampaignInputs } from "@/lib/studio/campaign"
import {
  archiveStudioConversation,
  cancelStudioTurn,
  conversationTitleFromMessage,
  createLocalUserMessage,
  createStudioConversation,
  downloadStudioTranscript,
  isRetryableStudioFailure,
  listStudioConversations,
  readStudioConversation,
  newStudioTurnId,
  renameStudioConversation,
  streamStudioMessage,
  type StudioClientResult,
} from "@/lib/studio/client"
import { studioText } from "@/lib/studio/copy"
import { STUDIO_MESSAGE_MAX } from "@/lib/studio/types"
import type {
  CampaignCommand,
  StudioCitationRef,
  StudioContextSummary,
  StudioConversation,
  StudioMessage,
  StudioPromptChip,
  StudioStreamStage,
} from "@/lib/studio/types"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"

import { StudioCampaignBrief } from "./campaign-brief"
import { StudioComposer } from "./composer"
import { StudioContextPanel } from "./context-panel"
import { StudioConversationRail } from "./conversation-rail"
import { StudioEmptyState } from "./empty-state"
import { StudioDraftBoundary, StudioUnavailable, useStudioDraft, type DraftSlot } from "./draft-session"
import { StudioEvidencePicker, restoreStudioEvidence } from "./evidence-picker"
import { LegacyNotesBanner } from "./legacy-notes-banner"
import { StudioMessageThread, type StudioThreadError } from "./message-thread"
import { StudioShareDialog } from "./share-dialog"
import { isStudioBlockedCode, studioBlockedText, studioErrorText, type StudioBlockedCode } from "./studio-errors"
import { useCampaignConversation } from "./use-campaign-conversation"

export type StudioViewProps = {
  locale: PrototypeLocale
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  userId: string
  role: WorkspaceRole
  locationSlug: string
  allowWorkspaceWide?: boolean
  locations: Array<{ id: string; slug: string; name: string }>
  conversations: StudioConversation[]
  activeConversationId: string | null
  initialMessages: StudioMessage[]
  initialHasMore: boolean
  contextSummary: StudioContextSummary | null
  chips: StudioPromptChip[]
  /** The workspace's IANA timezone; the rail groups recency headers by it. */
  timezone?: string
  initialGoalId?: string
  campaignInputs?: StudioCampaignInputs | null
  campaignResume?: CampaignCommand
}

type AiBlocked = StudioBlockedCode
type Recovery = {
  conversationId: string
  afterSeq: number
  text: string
  savedUserId: string | null
  failureMessage?: string
  /** Manual retry from history must not clear a separate unsent composer draft. */
  preserveDraft?: boolean
  /**
   * The owner pressed Stop. `ended`: the server confirms no turn is running,
   * so the thread is final. `pending`: the turn was told to stop and is still
   * closing. `unconfirmed`: the stop could not be delivered, so the server may
   * still finish and save the reply.
   */
  stopped?: StopState
  /** Automatic re-checks already made after a stop. */
  attempt?: number
}

type StopState = "ended" | "pending" | "unconfirmed"

/** One turn's Stop bookkeeping; it outlives the operation that started it. */
type TurnRecord = {
  conversationId: string
  turnId: string | undefined
  /** Response headers arrived: the turn holds the lock and listens for Stop. */
  accepted: boolean
  stopRequested: boolean
  cancel: Promise<StudioClientResult<{ status: "ended" | "pending" }>> | null
}

/**
 * Stop asks the server to end the turn (`cancelStudioTurn`). When that cannot
 * be confirmed, the turn may still finish and save its reply, so the view
 * re-reads the conversation on this schedule (about a minute, past the turn's
 * own deadline) and a reply that arrives anyway appears without a reload.
 */
export const STUDIO_STOP_RECHECK_MS = [2_000, 4_000, 8_000, 15_000, 30_000] as const
/** Newest pages bridged back to the sequence this reader already had. */
type IntervalRead =
  | { kind: "pages"; messages: StudioMessage[]; conversation: StudioConversation; hasMore: boolean }
  | { kind: "failed"; code: string }
  | { kind: "stale" }
type RetryIntent =
  | { kind: "send" }
  | { kind: "select"; conversationId: string }
  | { kind: "history" }
  | { kind: "archive"; conversationId: string }
  | ({ kind: "recover" } & Recovery)

function mergeConversation(list: StudioConversation[], conversation: StudioConversation): StudioConversation[] {
  // Archive is terminal. A history or status read may predate the archive.
  const existing = list.find(entry => entry.id === conversation.id)
  if (!existing) return [conversation, ...list]
  if (existing.status === "archived") return list
  return list.map(entry => entry.id === conversation.id ? conversation : entry)
}

function mergeMessage(list: StudioMessage[], message: StudioMessage): StudioMessage[] {
  const next = list.some((entry) => entry.id === message.id)
    ? list.map((entry) => (entry.id === message.id ? message : entry))
    : [...list, message]
  return next.slice().sort((a, b) => a.seq - b.seq)
}

/**
 * The client orchestrator for the Conversation Studio (design §8, §9).
 *
 * It owns the rail, the active conversation, the thread, the composer and the
 * context pane, and it is the only place that talks to the Studio API. The
 * server-rendered page hands it the initial rail/detail/briefing so a reload
 * resumes the same conversation; every later change is fetched through
 * `lib/studio/client.ts`.
 *
 * Chat-first rules this component enforces:
 * - the conversation is continuous: prior turns stay in the thread, a reload
 *   resumes the `?chat=` conversation, and a new turn never clears history;
 * - a turn appears optimistically but the final persisted `message` event is
 *   authoritative;
 * - a failure never fabricates an answer: the owner's text is either kept in
 *   the thread (it was stored) or handed back to the composer (nothing was
 *   written), with a localized banner and an explicit retry;
 * - the Studio cannot approve, export or publish; the artifact card only saves
 *   a draft as a version.
 */
export function StudioView(props: StudioViewProps) {
  const { workspaceId, userId, locale, workspaceSlug, locationSlug, activeConversationId, locations, role, allowWorkspaceWide } = props
  const active = props.conversations.find(row => row.id === activeConversationId)
  const scope = JSON.stringify([userId, workspaceId, role, locationSlug, activeConversationId, active?.status, active?.accessRole,
    allowWorkspaceWide, locations.map(location => location.id), props.initialGoalId, !!props.campaignInputs, props.campaignResume?.requestId])
  // Server navigation replaces the entire reader, including pending operations.
  // The workspace draft provider deliberately outlives that reader.
  return (
    <StudioDraftBoundary locale={locale} workspaceSlug={workspaceSlug} userId={userId} workspaceId={workspaceId}>
      <StudioAccess key={scope} {...props} />
    </StudioDraftBoundary>
  )
}

function StudioAccess(props: StudioViewProps) {
  const [revoked, setRevoked] = useState(false)
  const revoke = useCallback(() => setRevoked(true), [])
  if (revoked) return <StudioUnavailable locale={props.locale} workspaceSlug={props.workspaceSlug} />
  return <StudioReader {...props} revoke={revoke} />
}

function accessLost(failure: { code?: string; status?: number }) {
  return [401, 403, 404].includes(failure.status ?? 0) ||
    ["unauthenticated", "forbidden", "not_found"].includes(failure.code ?? "")
}

function studioUrl(location: string, chat: string | null, goal?: "preserve" | "promote_offer") {
  const url = new URL(window.location.href)
  if (goal !== "preserve") {
    url.searchParams.delete("review")
    url.searchParams.delete("version")
    if (url.hash.startsWith("#studio-campaign-")) url.hash = ""
  }
  url.searchParams.set("location", location)
  if (chat) {
    url.searchParams.set("chat", chat)
    url.searchParams.delete("new")
  } else {
    url.searchParams.delete("chat")
    url.searchParams.set("new", "1")
  }
  if (chat || goal !== "preserve") {
    url.searchParams.delete("ask")
    url.searchParams.delete("action")
    if (!chat && goal === "promote_offer") url.searchParams.set("ask", goal)
  }
  return `${url.pathname}${url.search}${url.hash}`
}

function StudioReader({
  revoke,
  locale,
  workspaceId,
  workspaceName,
  workspaceSlug,
  userId,
  role,
  locationSlug: initialLocationSlug,
  allowWorkspaceWide = true,
  locations,
  timezone,
  conversations: initialConversations,
  activeConversationId: initialActiveId,
  initialMessages,
  initialHasMore,
  contextSummary,
  chips,
  initialGoalId,
  campaignInputs,
  campaignResume,
}: StudioViewProps & { revoke: () => void }) {
  const router = useRouter()
  const t = studioText(locale)

  const [conversations, setConversations] = useState<StudioConversation[]>(initialConversations)
  const [activeId, setActiveId] = useState<string | null>(initialActiveId)
  const [messages, setMessages] = useState<StudioMessage[]>(initialMessages)
  const [hasMore, setHasMore] = useState(initialHasMore)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [locationSlug, setLocationSlug] = useState(initialLocationSlug)
  const [campaignOpen, setCampaignOpen] = useState(!!campaignInputs)
  const [dismissedBriefKey, setDismissedBriefKey] = useState<number>()
  const isMobile = useIsMobile()
  const [awaitingReader, setAwaitingReader] = useState(false)
  const [routing, startNavigation] = useTransition()
  const [verified, setVerified] = useState<StudioCitationRef[] | null>(null)
  const [optimisticUser, setOptimisticUser] = useState<StudioMessage | null>(null)
  const [pending, setPending] = useState<{ stage: StudioStreamStage | null; text: string } | null>(null)
  const [streaming, setStreaming] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<StudioThreadError | null>(null)
  const [retryIntent, setRetryIntent] = useState<RetryIntent | null>(null)
  const [recovering, setRecovering] = useState(false)
  const [shareOpen, setShareOpen] = useState(false)
  const [transcriptState, setTranscriptState] = useState<"idle" | "exporting" | "failed">("idle")
  const transcriptRequest = useRef(0)
  const [aiBlocked, setAiBlocked] = useState<AiBlocked | null>(null)
  const [railOpen, setRailOpen] = useState(false)
  // Context is on-demand at every width: a sheet over the thread, never a
  // permanent third column competing with the conversation.
  const [contextOpen, setContextOpen] = useState(false)
  const [focusKey, setFocusKey] = useState(0)
  const [newChatKey, setNewChatKey] = useState(0)

  const abortRef = useRef<AbortController | null>(null)
  const moreSummaryRef = useRef<HTMLElement>(null)
  const locationSelect = useRef<HTMLSelectElement>(null)
  // Every navigation or new turn owns its asynchronous results. A stopped
  // request may still settle after the owner starts another discussion.
  const archivedConversationIds = useRef(new Set<string>())
  const pendingGapRef = useRef<{ conversationId: string; afterSeq: number } | null>(null)
  const listRequest = useRef(0)
  const [listState, setListState] = useState<"ready" | "loading" | "failed">("ready")
  const activeIdRef = useRef<string | null>(initialActiveId)
  const operationRef = useRef(0)
  const draftRevision = useRef(0)
  const goalHandled = useRef(false)
  const turnRef = useRef<TurnRecord | null>(null)
  const recheckTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  function clearRecheck() {
    if (recheckTimer.current) clearTimeout(recheckTimer.current)
    recheckTimer.current = null
  }

  function beginOperation() {
    clearRecheck()
    operationRef.current += 1
    setRecovering(false)
    setLoadingConversation(false)
    setLoadingEarlier(false)
    return operationRef.current
  }

  function restoreTurnFocus() {
    const active = document.activeElement
    if (document.querySelector('[aria-modal="true"]')) return
    if (!active || active === document.body || active.closest(".studio-composer")) {
      setFocusKey((key) => key + 1)
    }
  }

  useLayoutEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])

  useLayoutEffect(() => () => {
    listRequest.current += 1
    operationRef.current += 1
    abortRef.current?.abort()
    if (recheckTimer.current) clearTimeout(recheckTimer.current)
  }, [])

  const activeConversation = conversations.find((conversation) => conversation.id === activeId) ?? null
  const archived = activeConversation?.status === "archived"

  // The picker always reflects the active conversation's scope. A conversation
  // bound to another location refreshes the server props (and the URL) so the
  // picker and briefing never describe a branch the thread is not in. A
  // workspace-wide conversation is the "all locations" scope, not the branch the
  // owner happened to open it from: the picker, URL, list reads and sends must
  // all use null so a reload selects the same scope the send did.
  function conversationScopeSlug(conversation: StudioConversation): string | null {
    if (conversation.locationId === null) return "all"
    return locations.find((location) => location.id === conversation.locationId)?.slug ?? null
  }
  // One canonical scope for the active thread: the picker, evidence scope and
  // bookmark repair all reuse this scalar rather than re-deriving it.
  const canonicalScopeSlug = activeConversation ? conversationScopeSlug(activeConversation) : null
  const pickerLocationSlug = canonicalScopeSlug ?? locationSlug
  const briefingScopeReady = pickerLocationSlug === initialLocationSlug
  const location = locations.find(row => row.slug === pickerLocationSlug)
  // Sends and evidence follow the active conversation, never the branch the page
  // was first rendered in: if a stale initial prop (or a creation response) puts
  // the thread in another scope, that scope still owns this turn's location.
  const locationId = activeConversation ? activeConversation.locationId : location?.id ?? null
  const effectiveLocationId = locationId

  const conversationReadOnly = activeConversation !== null && activeConversation.accessRole !== "owner" && activeConversation.accessRole !== "editor"
  const readOnly = archived || conversationReadOnly
  const canSaveVersions = !readOnly && (role === "owner" || role === "manager")
  const invalidScope = (pickerLocationSlug === "all" ? !allowWorkspaceWide : !location) ||
    (activeId !== null && !activeConversation) ||
    (activeConversation !== null && canonicalScopeSlug === null)
  const label = `${location?.name ?? workspaceName} · ${activeConversation ? activeConversation.title || t.rail.untitled : t.header.newChat}`
  const slot = useMemo<DraftSlot>(() => ({ workspaceId, userId, locationId, conversationId: activeId, locale, label }),
    [workspaceId, userId, locationId, activeId, locale, label])
  const { session, draft } = useStudioDraft(slot)
  // Pilot endpoints also return 404 when the feature is off. Only the
  // conversation read can distinguish that from losing access to this chat.
  const confirmCampaignChat = useCallback(async (chat: string, signal: AbortSignal) => {
    const detail = await readStudioConversation(workspaceId, chat, { limit: 1, signal })
    if (signal.aborted) return false
    if (!detail.ok) {
      if (accessLost(detail)) revoke()
      return false
    }
    const current = detail.data.conversation
    if (current.id !== chat || current.locationId !== locationId) {
      revoke()
      return false
    }
    setConversations(rows => mergeConversation(rows, current))
    return true
  }, [workspaceId, locationId, revoke])
  const draftText = readOnly ? "" : draft.message
  const checkingEvidence = !readOnly && draft.evidence.length > 0 && draft.evidence !== verified
  const evidence = checkingEvidence || readOnly ? [] : draft.evidence

  // A bookmark can pair an explicit `?chat=` with the shop the owner was viewing
  // when it was copied. The server already opened that thread in its canonical
  // scope, so repair just the explicit location key in the existing URL: every
  // other parameter (chat/from/new/…) and the hash are preserved, and a URL
  // that had no location parameter keeps none.
  useEffect(() => {
    if (!activeConversation || canonicalScopeSlug === null || typeof window === "undefined") return
    const url = new URL(window.location.href)
    if (url.searchParams.get("chat") !== activeConversation.id) return
    if (!url.searchParams.has("location")) return
    if (url.searchParams.get("location") === canonicalScopeSlug) return
    url.searchParams.set("location", canonicalScopeSlug)
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
  }, [activeConversation, canonicalScopeSlug])

  useLayoutEffect(() => {
    const permitted = new Set<string | null>(locations.map(row => row.id))
    if (allowWorkspaceWide) permitted.add(null)
    session.restrict(userId, workspaceId, permitted, role === "owner" || role === "manager")
    if (readOnly) session.forget(slot)
  }, [session, slot, locations, allowWorkspaceWide, readOnly, userId, workspaceId, role])

  useLayoutEffect(() => {
    if (!initialGoalId || goalHandled.current || invalidScope || initialActiveId || activeId || locationSlug !== initialLocationSlug) return
    goalHandled.current = true
    // Hydration starts with an empty snapshot even when this shop has a draft.
    // Read the live slot once so neither a remount nor a later edit is overwritten.
    const current = session.read(slot)
    if (current.message || current.evidence.length || current.brief || current.refinement) return
    const goal = chips.find(chip => chip.id === initialGoalId)
    if (goal) session.update(slot, { message: goal.message })
  }, [initialGoalId, invalidScope, initialActiveId, activeId, locationSlug, initialLocationSlug, session, slot, chips])

  useLayoutEffect(() => {
    if (invalidScope) return
    const currentUrl = new URL(window.location.href)
    // A bookmark written without a location keeps its original shape. The
    // active conversation still supplies the canonical scope to the UI.
    if (initialActiveId !== null && !currentUrl.searchParams.has("location")) return
    const href = studioUrl(initialLocationSlug, initialActiveId, "preserve")
    if (href !== currentUrl.pathname + currentUrl.search + currentUrl.hash) {
      window.history.replaceState(null, "", href)
    }
  }, [initialLocationSlug, initialActiveId, invalidScope])

  useEffect(() => {
    if (!checkingEvidence || !locationId || invalidScope) return
    const controller = new AbortController()
    const { signal } = controller
    void restoreStudioEvidence(workspaceId, locationId, locale, draft.evidence, signal).then(refs => {
      if (signal.aborted) return
      setVerified(refs)
      session.update(slot, { evidence: refs })
    }).catch(error => {
      if (signal.aborted) return
      if (accessLost(error)) return revoke()
      session.update(slot, { evidence: [] })
      setError({ code: "unavailable", message: t.evidence.failed, retryable: false })
    })
    return () => controller.abort()
  }, [session, slot, workspaceId, locationId, locale, draft.evidence, checkingEvidence, invalidScope, revoke, t.evidence.failed])

  function setEvidence(refs: StudioCitationRef[]) {
    setVerified(refs)
    session.update(slot, { evidence: refs })
  }

  function setDraftText(text: string | ((current: string) => string), conversationId = activeId) {
    draftRevision.current += 1
    const target = { ...slot, conversationId }
    session.update(target, { message: typeof text === "string" ? text : text(session.read(target).message) })
  }

  function prepareStarter(message: string) {
    const current = session.read(slot).message
    if (!current.includes(message)) setDraftText(current ? `${current}\n${message}` : message)
    setFocusKey(key => key + 1)
  }

  async function exportTranscript() {
    if (!activeConversation || transcriptState === "exporting") return
    const request = ++transcriptRequest.current
    setTranscriptState("exporting")
    const result = await downloadStudioTranscript(workspaceId, activeConversation.id, locale)
    if (request !== transcriptRequest.current) return
    if (!result.ok && accessLost(result)) return revoke()
    setTranscriptState(result.ok ? "idle" : "failed")
  }

  function resetTranscript() {
    transcriptRequest.current += 1
    setTranscriptState("idle")
  }

  function toggleContext() {
    setRailOpen(false)
    setShareOpen(false)
    setContextOpen((open) => !open)
  }

  function closeContext() {
    setContextOpen(false)
  }

  function syncUrl(chat: string | null, slug = locationSlug, campaign = false) {
    const href = studioUrl(slug, chat, campaign ? "promote_offer" : undefined)
    if (campaign || slug !== locationSlug || awaitingReader || routing) {
      // While a replacement is outstanding, route every selection through
      // Next. Only the exact original branch AND chat can reuse this reader.
      // A different pair mounts a fresh StudioAccess with its own reader.
      setAwaitingReader(slug !== initialLocationSlug || chat !== initialActiveId)
      startNavigation(() => router.replace(href, { scroll: false }))
    } else {
      window.history.replaceState(null, "", href)
    }
  }

  async function readConversationInterval(conversationId: string, afterSeq: number, operation: number): Promise<IntervalRead> {
    let detail = await readStudioConversation(workspaceId, conversationId)
    if (operation !== operationRef.current) return { kind: "stale" }
    const pages: StudioMessage[][] = []
    // Other editors may have added more than a page since this reader's last
    // message. Bridge that interval before merging, otherwise Load earlier
    // would skip the gap entirely.
    let beforeSeq = Infinity
    while (detail.ok) {
      if (detail.data.conversation.id !== conversationId || detail.data.conversation.locationId !== locationId) {
        return { kind: "failed", code: "not_found" }
      }
      const { messages: page, hasMore: more } = detail.data
      pages.push(page)
      const first = page[0]
      if (!more || (first && first.seq <= afterSeq + 1)) break
      if (!first || first.seq >= beforeSeq) return { kind: "failed", code: "unavailable" }
      beforeSeq = first.seq
      detail = await readStudioConversation(workspaceId, conversationId, { beforeSeq: first.seq })
      if (operation !== operationRef.current) return { kind: "stale" }
    }
    if (!detail.ok) return { kind: "failed", code: accessLost(detail) ? "not_found" : detail.code }
    return {
      kind: "pages",
      messages: pages.reverse().flat(),
      conversation: detail.data.conversation,
      hasMore: detail.data.hasMore,
    }
  }

  function mergeInterval(interval: Extract<IntervalRead, { kind: "pages" }>): void {
    // Keep the pages the reader loaded earlier. A newer server copy of the
    // same message wins, including an acknowledgement received over the stream.
    setMessages((current) => {
      const rows = new Map(current.map((message) => [message.id, message]))
      for (const message of interval.messages) rows.set(message.id, message)
      return [...rows.values()].sort((a, b) => a.seq - b.seq)
    })
    if (!interval.hasMore) setHasMore(false)
    setConversations(current => archivedConversationIds.current.has(interval.conversation.id) ? current : mergeConversation(current, interval.conversation))
  }

  async function reconcile(recovery: Recovery, operation: number, { quiet = false }: { quiet?: boolean } = {}) {
    // A timed re-check after a stop runs in the background: it must not lock
    // the composer or move focus while the owner types their next message.
    if (!quiet) setRecovering(true)
    const interval = await readConversationInterval(recovery.conversationId, recovery.afterSeq, operation)
    if (interval.kind === "stale" || operation !== operationRef.current) return
    if (!quiet) {
      setRecovering(false)
      restoreTurnFocus()
    }
    setRetryIntent({ kind: "recover", ...recovery })
    if (interval.kind === "failed") {
      if (accessLost(interval)) return revoke()
      if (!recovery.savedUserId) setDraftText((current) => current || recovery.text, recovery.conversationId)
      if (scheduleStoppedRecheck(recovery, operation)) return
      setError({
        code: interval.code,
        // A saved turn whose history bridge failed is still waiting for its
        // intervening pages, not a failed request that changed nothing.
        message: recovery.failureMessage ?? studioErrorText(t, interval.code),
        retryable: true,
        retryLabel: t.message.checkResponse,
      })
      return
    }
    const latest = interval.messages
    mergeInterval(interval)
    // This bridge started at or before the earliest recorded hole, so the gap
    // is now filled; recovery via check-response therefore also closes it.
    const pendingGap = pendingGapRef.current
    if (pendingGap && pendingGap.conversationId === recovery.conversationId && recovery.afterSeq <= pendingGap.afterSeq) {
      pendingGapRef.current = null
    }
    // Only an acknowledgement id can prove this turn was saved. Text alone is
    // ambiguous: another tab on this account, or a teammate, may have posted the
    // exact same question, so an unacknowledged match must never claim success.
    const index = recovery.savedUserId
      ? latest.findIndex((message) => message.role === "user" && message.id === recovery.savedUserId)
      : -1
    const user = latest[index]
    if (user) {
      setRetryIntent({ ...recovery, kind: "recover", savedUserId: user.id })
      if (!recovery.preserveDraft) setDraftText((current) => current === recovery.text ? "" : current, recovery.conversationId)
    }
    if (user && latest[index + 1]?.role === "assistant") {
      setError(null)
      setRetryIntent(null)
      return
    }
    // A missing acknowledgement is not proof of rollback. Read history again
    // on recovery; never automatically append a second copy of this question.
    const ambiguous = !recovery.savedUserId && latest.some((message) => message.role === "user" && message.content === recovery.text && message.seq > recovery.afterSeq)
    if (!user && !recovery.savedUserId) setDraftText((current) => current || recovery.text, recovery.conversationId)
    if (!ambiguous && recovery.stopped === "ended") {
      // No turn is running any more, so what the thread shows is final. A
      // question that was never saved is back in the box, and says so.
      setRetryIntent(null)
      setError(user ? null : { code: "stopped", tone: "notice", message: t.message.stoppedNotSaved, retryable: false })
      return
    }
    if (!ambiguous && scheduleStoppedRecheck(user ? { ...recovery, savedUserId: user.id } : recovery, operation)) return
    setError({
      code: "stream",
      message: ambiguous ? t.message.ambiguousRecovery : t.message.responsePending,
      retryable: true,
      retryLabel: t.message.checkResponse,
    })
  }

  /**
   * After a stop, show a neutral notice and check again later, while this is
   * still the current operation. Returns false when this was not a stop.
   */
  function scheduleStoppedRecheck(recovery: Recovery, operation: number): boolean {
    if (!recovery.stopped) return false
    const attempt = recovery.attempt ?? 0
    // Only an undelivered stop may still end in a saved reply; a delivered one
    // is closing and will leave a "stopped" notice in the thread.
    const message = recovery.stopped === "unconfirmed" ? t.message.stoppedPending : t.message.stopping
    setError({ code: "stopped", tone: "notice", message, retryable: true, retryLabel: t.message.checkResponse })
    const delay = STUDIO_STOP_RECHECK_MS[attempt]
    if (delay === undefined) return true
    clearRecheck()
    recheckTimer.current = setTimeout(() => {
      recheckTimer.current = null
      if (operation !== operationRef.current) return
      void reconcile({ ...recovery, attempt: attempt + 1 }, operation, { quiet: true })
    }, delay)
    return true
  }

  function bindCreated(conversation: StudioConversation) {
    session.bindConversation(slot, conversation.id)
    setConversations((current) => mergeConversation(current, conversation))
    setActiveId(conversation.id)
    setMessages([])
    setHasMore(false)
    const createdScope = conversation.locationId === null
      ? "all"
      : locations.find((location) => location.id === conversation.locationId)?.slug ?? null
    if (createdScope !== null && createdScope !== locationSlug) {
      // The creation response is authoritative for the new thread's scope, even
      // when the server placed it more broadly/narrowly than the picker asked.
      setLocationSlug(createdScope)
      setConversations([conversation])
      void loadConversationList(conversation.locationId)
      syncUrl(conversation.id, createdScope)
      router.refresh()
    } else {
      syncUrl(conversation.id)
    }
  }

  async function refreshCampaignHistory(chat: string, afterSeq: number, operation: number) {
    const gap = pendingGapRef.current
    const from = gap?.conversationId === chat ? Math.min(afterSeq, gap.afterSeq) : afterSeq
    const interval = await readConversationInterval(chat, from, operation)
    if (interval.kind === "stale" || operation !== operationRef.current) return false
    if (interval.kind === "failed") {
      if (accessLost(interval)) revoke()
      else pendingGapRef.current = { conversationId: chat, afterSeq: from }
      return false
    }
    pendingGapRef.current = null
    mergeInterval(interval)
    return true
  }

  async function send(text: string, { preserveDraft = false }: { preserveDraft?: boolean } = {}) {
    const content = text.trim()
    if (!content || content.length > STUDIO_MESSAGE_MAX || submitDisabled) return
    setAiBlocked(null)
    const operation = beginOperation()
    setError(null)
    setRetryIntent(null)
    setSending(true)

    let conversationId = activeId
    // The thread that receives this turn owns the location sent with it; only a
    // brand-new conversation falls back to the picker's current scope.
    let turnLocationId = effectiveLocationId
    if (!conversationId) {
      const created = await createStudioConversation(workspaceId, locationId, undefined, userId)
      if (operation !== operationRef.current) return
      if (!created.ok) {
        if (accessLost(created)) return revoke()
        setSending(false)
        setDraftText(content)
        setRetryIntent({ kind: "send" })
        setError({ code: created.code, message: studioErrorText(t, created.code), retryable: isRetryableStudioFailure(created.code) })
        return
      }
      const allowedCreatedLocation = created.data.locationId === null
        ? allowWorkspaceWide
        : locations.some((location) => location.id === created.data.locationId)
      if (!allowedCreatedLocation || created.data.status !== "active" || created.data.accessRole !== "owner") return revoke()
      conversationId = created.data.id
      turnLocationId = created.data.locationId
      bindCreated(created.data)
    }

    const baseSeq = messages.reduce((max, message) => Math.max(max, message.seq), 0)
    const optimistic = createLocalUserMessage(conversationId, content, baseSeq + 1)
    setOptimisticUser(optimistic)
    setPending({ stage: "reading", text: "" })
    setStreaming(true)
    setSending(false)
    if (!preserveDraft) setDraftText("", conversationId)
    const clearedRevision = draftRevision.current

    const controller = new AbortController()
    abortRef.current = controller
    let savedUserId: string | null = null
    const turnId = newStudioTurnId()
    const turn: TurnRecord = { conversationId, turnId, accepted: false, stopRequested: false, cancel: null }
    turnRef.current = turn

    const documentVersionIds = evidence.filter((ref) => ref.source === "document").map((ref) => ref.documentVersionId)
    const searchBriefIds = evidence.filter((ref) => ref.source === "search_brief").map((ref) => ref.searchBriefId)
    const result = await streamStudioMessage(
      workspaceId,
      conversationId,
      {
        text: content,
        ...(turnLocationId ? { locationId: turnLocationId } : {}),
        ...(documentVersionIds.length ? { documentVersionIds } : {}),
        ...(searchBriefIds.length ? { searchBriefIds } : {}),
        ...(turnId ? { turnId } : {}),
      },
      {
        signal: controller.signal,
        locale, userId,
        onAccepted: () => {
          turn.accepted = true
          // A Stop pressed before the turn was listening is delivered now.
          if (turn.stopRequested) {
            requestCancel(turn)
            controller.abort()
          }
        },
        onEvent: (event) => {
          if (operation !== operationRef.current) return
          // Stored messages stay authoritative after a stop; progress does not.
          if (turn.stopRequested && (event.type === "status" || event.type === "delta")) return
          if (event.type === "status") {
            setPending((current) => ({ stage: event.stage, text: current?.text ?? "" }))
            return
          }
          if (event.type === "user") {
            const saved = event.message
            if (saved.conversationId !== conversationId) return revoke()
            session.update({ ...slot, conversationId }, { evidence: [] })
            savedUserId = saved.id
            // Mark the interval synchronously as soon as the acknowledgement
            // proves a gap. A superseding send can then never orphan the hole,
            // even if its own stream resolves before this turn's history read.
            if (saved.seq > baseSeq + 1) {
              const pending = pendingGapRef.current
              if (!pending || pending.conversationId !== conversationId || baseSeq < pending.afterSeq) {
                pendingGapRef.current = { conversationId, afterSeq: baseSeq }
              }
            }
            setConversations((current) => current.map((row) => row.id === saved.conversationId
              ? { ...row, title: row.title.trim() ? row.title : conversationTitleFromMessage(saved.content), lastMessageAt: saved.createdAt }
              : row))
            setOptimisticUser(null)
            setMessages((current) => mergeMessage(current, event.message))
            return
          }
          if (event.type === "delta") {
            setPending((current) => ({ stage: current?.stage ?? "thinking", text: `${current?.text ?? ""}${event.text}` }))
            return
          }
          if (event.type === "message") {
            if (event.conversation.id !== conversationId || event.conversation.locationId !== turnLocationId ||
                event.message.conversationId !== conversationId) return revoke()
            setPending(null)
            setMessages((current) => mergeMessage(current, event.message))
            setConversations(current => archivedConversationIds.current.has(event.conversation.id) ? current : mergeConversation(current, event.conversation))
          }
        },
      },
    )

    if (turnRef.current === turn) turnRef.current = null
    if (operation !== operationRef.current) return
    abortRef.current = null
    setStreaming(false)
    setPending(null)
    setSending(false)
    // Restore only focus owned by this turn, never an overlay or another control.
    restoreTurnFocus()

    if (result.ok) {
      setRetryIntent(null)
      // The reply finished before the stop reached it; it is in the thread.
      if (turn.stopRequested) setError(null)
      // A gap was already marked synchronously from the user event. Reuse
      // recovery (with this turn's acknowledged id) to bridge it; a failed read
      // surfaces the normal check-response banner instead of being forgotten.
      const gap = pendingGapRef.current
      if (gap && gap.conversationId === conversationId) {
        await reconcile({ conversationId, afterSeq: gap.afterSeq, text: content, savedUserId, failureMessage: t.message.historyLoadFailed }, operation)
      }
      return
    }

    // A pre-stream 404 can also mean a withdrawn document or search brief.
    // Preserve this unsent message before awaiting the independent chat read.
    if (!savedUserId && result.status === 404 && evidence.length > 0) {
      setOptimisticUser(null)
      // Stop can reopen the composer before headers arrive. Even an edit
      // back to an empty message belongs to the owner, not this request.
      if (!preserveDraft && draftRevision.current === clearedRevision) setDraftText(text, conversationId)
      setRecovering(true)
      const status = await readStudioConversation(workspaceId, conversationId, { limit: 1 })
      if (operation !== operationRef.current) return
      setRecovering(false)
      if (!status.ok) {
        if (accessLost(status)) return revoke()
        setError({ code: status.code, message: studioErrorText(t, status.code), retryable: false })
        return
      }
      const current = status.data.conversation
      if (current.id !== conversationId || current.locationId !== turnLocationId) return revoke()
      setConversations(rows => mergeConversation(rows, current))
      if (current.status === "active" && current.accessRole !== "viewer") {
        // Reopen the picker with a fresh library and restore only valid ids.
        setNewChatKey(key => key + 1)
        setVerified(null)
        setError({ code: "unavailable", message: t.evidence.failed, retryable: false })
      }
      return
    }
    if (accessLost(result)) return revoke()
    if (result.code === "archived") {
      setOptimisticUser(null)
      setConversations(current => current.map(row => row.id === conversationId ? { ...row, status: "archived" } : row))
      return
    }
    // A busy refusal did not accept this new question. Keep its text without
    // treating an arbitrary timer as proof that the server finished.
    if (result.code === "conversation_busy") {
      setOptimisticUser(null)
      setDraftText(content, conversationId)
      setRetryIntent(null)
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: false })
      return
    }

    const providerRefused = isStudioBlockedCode(result.code)
    if (savedUserId || result.code === "aborted" || result.code === "network" || result.code === "stream" || (result.status >= 500 && !providerRefused)) {
      setOptimisticUser(null)
      let stopped: StopState | undefined
      if (turn.stopRequested && result.code === "aborted") {
        if (result.error === "stopped") {
          stopped = "ended"
        } else {
          const cancelled = turn.cancel ? await turn.cancel : null
          if (operation !== operationRef.current) return
          stopped = cancelled?.ok ? cancelled.data.status : "unconfirmed"
        }
      }
      await reconcile({
        conversationId, afterSeq: baseSeq, text: content, savedUserId,
        ...(preserveDraft ? { preserveDraft: true } : {}),
        ...(stopped ? { stopped } : {}),
      }, operation)
      return
    }

    // A definite pre-write refusal can be retried as a new submission.
    setOptimisticUser(null)
    if (!preserveDraft) setDraftText(content, conversationId)
    setRetryIntent({ kind: "send" })
    if (isStudioBlockedCode(result.code)) setAiBlocked(result.code)
    setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
  }

  /** Ask the server to end this turn, once; the answer is awaited by `send`. */
  function requestCancel(turn: TurnRecord) {
    if (!turn.turnId || turn.cancel) return
    turn.cancel = cancelStudioTurn(workspaceId, turn.conversationId, turn.turnId)
  }

  function stopTurn() {
    const turn = turnRef.current
    if (turn) turn.stopRequested = true
    // Before the response headers arrive the turn may not be listening yet:
    // keep the request open and let `onAccepted` deliver the stop. Either way
    // the owner sees the reply stop at once.
    if (!turn || turn.accepted) {
      if (turn) requestCancel(turn)
      abortRef.current?.abort()
      abortRef.current = null
    }
    setStreaming(false)
    setPending(null)
    setOptimisticUser(null)
    setError({ code: "stopped", tone: "notice", message: t.message.stopping, retryable: false })
    restoreTurnFocus()
  }

  const invalidRetryDraft = retryIntent?.kind === "send" && (!draftText.trim() || draftText.length > STUDIO_MESSAGE_MAX)

  function retry() {
    if (recovering || streaming || sending || loadingConversation || loadingEarlier || invalidRetryDraft || campaign.refinement) return
    const intent = retryIntent
    if (!intent) return
    setError(null)
    setRetryIntent(null)
    if (intent.kind === "recover") void reconcile(intent, beginOperation())
    if (intent.kind === "select") void selectConversation(intent.conversationId)
    if (intent.kind === "history") void loadEarlier()
    if (intent.kind === "archive") void archiveConversation(intent.conversationId)
    if (intent.kind === "send") void send(draftText)
  }

  async function selectConversation(conversationId: string) {
    if (streaming || sending) return
    setRailOpen(false)
    if (conversationId === activeId && !loadingConversation) {
      setFocusKey((key) => key + 1)
      return
    }
    setError(null)
    setRetryIntent(null)
    const operation = beginOperation()
    setLoadingConversation(true)
    const result = await readStudioConversation(workspaceId, conversationId)
    if (operation !== operationRef.current) return
    setLoadingConversation(false)
    if (archivedConversationIds.current.has(conversationId)) return
    if (!result.ok) {
      if (accessLost(result)) return revoke()
      restoreTurnFocus()
      setRetryIntent({ kind: "select", conversationId })
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      return
    }
    const selected = result.data.conversation
    const slug = selected.locationId === null
      ? allowWorkspaceWide ? "all" : undefined
      : locations.find(row => row.id === selected.locationId)?.slug
    if (!slug || selected.id !== conversationId) return revoke()
    resetTranscript()
    campaign.reset()
    setAiBlocked(null)
    setShareOpen(false)
    setContextOpen(false)
    setVerified(null)
    setNewChatKey(key => key + 1)
    pendingGapRef.current = null
    setActiveId(result.data.conversation.id)
    setMessages(result.data.messages)
    setHasMore(result.data.hasMore)
    if (slug !== locationSlug) {
      setLocationSlug(slug)
      setConversations([selected])
      void loadConversationList(selected.locationId)
    } else {
      setConversations((current) => mergeConversation(current, selected).filter(
        (conversation) => conversation.status !== "archived" || conversation.id === selected.id,
      ))
    }
    setOptimisticUser(null)
    setPending(null)
    // A rail read contains references only. Ask the page for fresh permissions
    // and scoped inputs even when this saved campaign is in the same shop.
    const resume = role !== "viewer" && selected.status === "active" && selected.accessRole !== "viewer" &&
      result.data.messages.some(message => message.role === "user" && message.parts.some(part => part.kind === "campaign"))
    const bound = session.read({ ...slot, conversationId: selected.id, locationId: selected.locationId }).brief?.has("new")
    setCampaignOpen(resume)
    syncUrl(selected.id, slug, resume)
    setRailOpen(false)
    if (bound || resume) setFocusKey(0)
    else setFocusKey((key) => key + 1)
  }

  function newConversation() {
    startConversation(false)
  }

  function startConversation(promotion: boolean) {
    if (streaming || sending) return
    if (!activeId) {
      if (!session.confirmDiscard(slot)) return
      session.forget(slot)
    }
    beginOperation()
    campaign.reset()
    // Starting over also replaces an unsaved draft whose activeId is still null.
    setNewChatKey((key) => key + 1)
    resetTranscript()
    setActiveId(null)
    setMessages([])
    setHasMore(false)
    setOptimisticUser(null)
    setPending(null)
    setError(null)
    setRetryIntent(null)
    setAiBlocked(null)
    setShareOpen(false)
    setVerified(null)
    pendingGapRef.current = null
    // The archived conversation kept its row only while it was on screen. Once a
    // fresh chat replaces it, the normal rail must not list it (the server list
    // would not either) until its bookmark is opened again.
    setConversations((current) => current.filter((conversation) => conversation.status !== "archived"))
    const restore = role !== "viewer" && (promotion || !!session.read({ ...slot, conversationId: null }).brief)
    setCampaignOpen(restore)
    syncUrl(null, locationSlug, restore)
    setRailOpen(false)
    setFocusKey((key) => restore && isMobile ? 0 : key + 1)
  }

  async function loadConversationList(scopedId: string | null) {
    const request = ++listRequest.current
    setListState("loading")
    const result = await listStudioConversations(workspaceId, scopedId)
    if (request !== listRequest.current) return
    if (!result.ok) {
      if (accessLost(result)) return revoke()
      setListState("failed")
      return
    }
    // Preserve a conversation created or opened while the list was loading, but
    // never let a pre-archive snapshot re-add a row this mount already archived.
    // The selected conversation is always kept: its archived row is what disables
    // the composer, so a late list response must not unlock that chat.
    setConversations((current) => {
      const kept = current.filter((entry) => entry.id === activeIdRef.current
        ? true
        : entry.status !== "archived" && !archivedConversationIds.current.has(entry.id))
      const known = new Set(kept.map((entry) => entry.id))
      return [
        ...kept,
        ...result.data.filter((row) => !known.has(row.id) && row.status !== "archived" &&
          !archivedConversationIds.current.has(row.id) &&
          (row.locationId === null ? allowWorkspaceWide :
            (!scopedId || scopedId === row.locationId) && locations.some(location => location.id === row.locationId))),
      ]
    })
    setListState("ready")
  }

  function changeLocation(slug: string) {
    if (streaming || sending || slug === locationSlug) return
    const next = locations.find(row => row.slug === slug)
    if (slug === "all" ? !allowWorkspaceWide : !next) return
    beginOperation()
    resetTranscript()
    campaign.reset()
    pendingGapRef.current = null
    setAiBlocked(null)
    setShareOpen(false)
    setVerified(null)
    setConversations([])
    setContextOpen(false)
    setLocationSlug(slug)
    setActiveId(null)
    setMessages([])
    setHasMore(false)
    setOptimisticUser(null)
    setPending(null)
    setError(null)
    setRetryIntent(null)
    const restore = role !== "viewer" && (campaignOpen || !!session.read({ ...slot, locationId: next?.id ?? null, conversationId: null }).brief)
    setCampaignOpen(restore)
    syncUrl(null, slug, restore)
    setRailOpen(false)
    void loadConversationList(next?.id ?? null)
  }

  async function archiveConversation(conversationId: string): Promise<boolean> {
    if (streaming || sending) return false
    const row = conversations.find(row => row.id === conversationId)
    if (!row || row.status !== "active" || row.accessRole !== "owner") return false
    const target = { ...slot, conversationId, locationId: row.locationId }
    if (!session.confirmDiscard(target)) return false
    const operation = operationRef.current
    const result = await archiveStudioConversation(workspaceId, conversationId)
    if (!result.ok) {
      // A failure that settles after the owner navigated on must not cover the
      // conversation they moved to; the retry intent is also stale.
      if (operation === operationRef.current) {
        if (accessLost(result)) {
          revoke()
          return false
        }
        setRetryIntent({ kind: "archive", conversationId })
        setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      }
      return false
    }
    // Remember the id before touching the rail: an in-flight list read may still
    // hold the pre-archive snapshot and must not resurrect the row as active.
    archivedConversationIds.current.add(conversationId)
    session.forget(target)
    // Apply a successful archive even when the owner has already navigated on.
    // A non-selected row disappears immediately; the conversation still on screen
    // keeps its archived row so the read-only transcript, access role and
    // bookmarked `?chat=` URL stay coherent until the owner leaves it.
    setConversations((current) => conversationId === activeIdRef.current
      ? mergeConversation(current, result.data)
      : current.filter((conversation) => conversation.id !== conversationId))
    return true
  }

  async function renameConversation(conversationId: string, title: string): Promise<StudioConversation | null> {
    const request = listRequest.current
    const result = await renameStudioConversation(workspaceId, conversationId, title)
    if (!result.ok || request !== listRequest.current || archivedConversationIds.current.has(conversationId)) {
      if (!result.ok && accessLost(result)) revoke()
      return null
    }
    setConversations((current) => current.map(row => row.id === conversationId ? { ...row, title: result.data.title } : row))
    return result.data
  }

  async function loadEarlier() {
    const conversationId = activeId
    const first = messages[0]
    if (!conversationId || !first || loadingEarlier) return
    if (retryIntent?.kind === "history") {
      setError(null)
      setRetryIntent(null)
    }
    const operation = operationRef.current
    setLoadingEarlier(true)
    const result = await readStudioConversation(workspaceId, conversationId, { beforeSeq: first.seq })
    if (operation !== operationRef.current) return
    setLoadingEarlier(false)
    if (!result.ok) {
      if (accessLost(result)) return revoke()
      setRetryIntent({ kind: "history" })
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      return
    }
    if (result.data.conversation.id !== conversationId || result.data.conversation.locationId !== locationId) return revoke()
    setConversations(current => mergeConversation(current, result.data.conversation))
    setMessages((current) => {
      const known = new Set(current.map((message) => message.id))
      return [...result.data.messages.filter((message) => !known.has(message.id)), ...current]
    })
    setHasMore(result.data.hasMore)
  }

  const blockedNote = archived ? t.notices.archived : aiBlocked ? studioBlockedText(t, aiBlocked) : null
  const readingBusy = streaming || sending || recovering || loadingConversation
  const composerDisabled = readingBusy || readOnly || checkingEvidence
  // The outgoing reader will abort any turn when the new server page mounts.
  // Allow edits to the destination slot but wait for that page before sending.
  const readerDisabled = composerDisabled || awaitingReader || routing
  const showCampaign = campaignOpen && canSaveVersions && !awaitingReader && !routing &&
    initialLocationSlug === locationSlug && campaignInputs?.locationSlug === locationSlug &&
    (initialActiveId ? campaignResume?.conversationId === activeId && activeId === initialActiveId : !campaignResume)
  const campaign = useCampaignConversation({
    slot, messages, workspaceSlug, locationSlug, revoke, sending, setSending,
    confirmChat: confirmCampaignChat,
    enabled: !invalidScope && !loadingConversation && !awaitingReader && !routing,
    initialInputs: showCampaign ? campaignInputs : undefined, navigation: newChatKey,
    fresh: showCampaign && !campaignResume, writable: canSaveVersions && !invalidScope,
    readDisabled: readingBusy || loadingEarlier || awaitingReader || routing || invalidScope,
    disabled: readerDisabled || loadingEarlier,
    begin: beginOperation, current: operation => operationRef.current === operation,
    history: refreshCampaignHistory, bind: bindCreated, focus: () => setFocusKey(key => key + 1),
    newBrief: () => startConversation(true),
  })
  const { refinement } = campaign
  const brief = !loadingConversation && !campaign.tail && campaign.brief &&
    (campaign.brief.resume || dismissedBriefKey !== newChatKey) ? campaign.brief : null
  const mobileBrief = isMobile && !!brief && !refinement && !streaming

  function closeMobileBrief() {
    brief?.onCancel?.()
    // A saved "new" brief can reopen independently of the promotion URL.
    // Dismiss it for this visit without discarding either draft.
    setDismissedBriefKey(newChatKey)
    if (!activeId) {
      setCampaignOpen(false)
      syncUrl(null)
    }
  }

  const submitDisabled = readerDisabled || campaign.pending || !!refinement?.disabled
  const homeHref = `/${locale}/owner/${workspaceSlug}?location=${encodeURIComponent(pickerLocationSlug)}`
  const notesHref = `/${locale}/owner/${workspaceSlug}/conversation/notes?location=${encodeURIComponent(pickerLocationSlug)}`

  if (invalidScope) return <StudioUnavailable locale={locale} workspaceSlug={workspaceSlug} />
  return (
    <div className="studio-root" data-rail={railOpen ? "open" : "closed"} data-context-drawer={contextOpen ? "open" : "closed"}>
      <div className="studio-layout">
        <StudioConversationRail
          key={JSON.stringify([workspaceId, pickerLocationSlug])}
          workspaceId={workspaceId}
          locationId={locationId}
          timezone={timezone}
          locale={locale}
          conversations={conversations}
          listNotice={listState === "loading" ? <p role="status">{t.status.reading}</p> : listState === "failed" ? (
            <div role="alert">
              <p>{t.rail.loadFailed}</p>
              <Button type="button" size="sm" onClick={() => void loadConversationList(locationId)}>{t.message.retry}</Button>
            </div>
          ) : undefined}
          activeId={activeId}
          disabled={streaming || sending}
          open={railOpen}
          onClose={() => setRailOpen(false)}
          onSelect={(id) => void selectConversation(id)}
          onNew={newConversation}
          onArchive={archiveConversation}
          onRename={renameConversation}
        />

        <section className="studio-main" aria-label={t.nav.aria}>
          <header className="studio-header">
            <div className="studio-header-brand">
              <Link className="studio-back" href={homeHref} aria-label={t.header.back} title={t.header.back}>
                <ArrowLeft aria-hidden="true" />
              </Link>
              <button type="button" className="studio-icon-button studio-rail-toggle" onClick={() => { setContextOpen(false); setShareOpen(false); setRailOpen(true) }} aria-label={t.rail.open} title={t.rail.open}>
                <Menu aria-hidden="true" />
              </button>
              <div>
                <p className="studio-header-eyebrow">{workspaceName}</p>
                <h1>{t.header.title}</h1>
              </div>
            </div>
            <div className="studio-header-actions">
              {locations.length > 0 && (
                <label className="studio-location">
                  <span className="sr-only">{t.context.location}</span>
                  <select ref={locationSelect} value={pickerLocationSlug} onChange={(event) => changeLocation(event.target.value)} disabled={streaming || sending} aria-label={t.context.location}>
                    {locations.map((location) => (
                      <option key={location.id} value={location.slug}>{location.name}</option>
                    ))}
                    {allowWorkspaceWide && <option value="all">{workspaceName}</option>}
                  </select>
                </label>
              )}
              <button
                type="button"
                className="studio-icon-button studio-context-toggle"
                onClick={toggleContext}
                aria-label={contextOpen ? t.header.hideContext : t.header.context}
                aria-expanded={contextOpen}
                title={contextOpen ? t.header.hideContext : t.header.context}
              >
                <PanelRight aria-hidden="true" />
              </button>
              <Button type="button" size="sm" className="studio-new-chat" onClick={newConversation} disabled={streaming || sending} aria-label={t.header.newChat}>
                <Plus aria-hidden="true" />
                <span>{t.header.newChat}</span>
              </Button>
              <details className="studio-more">
                <summary ref={moreSummaryRef} className="studio-icon-button studio-more-toggle" aria-label={t.header.more} title={t.header.more}>
                  <MoreHorizontal aria-hidden="true" />
                </summary>
                <div className="studio-more-menu">
                  {activeConversation && (
                    <button type="button" onClick={() => void exportTranscript()} disabled={transcriptState === "exporting"}>
                      <Download aria-hidden="true" />
                      <span>{transcriptState === "exporting" ? t.transcript.exporting : t.transcript.export}</span>
                    </button>
                  )}
                  {activeConversation?.accessRole === "owner" && canSaveVersions && (
                    <button type="button" onClick={(event) => {
                      event.currentTarget.closest("details")?.removeAttribute("open")
                      setContextOpen(false)
                      setRailOpen(false)
                      setShareOpen(true)
                    }}>
                      <Share2 aria-hidden="true" />
                      <span>{t.share.action}</span>
                    </button>
                  )}
                  <Link href={notesHref}>
                    <FileText aria-hidden="true" />
                    <span>{t.header.oldNotes}</span>
                  </Link>
                </div>
              </details>
            </div>
          </header>
          {transcriptState === "failed" && <p className="studio-role-note" role="alert">{t.transcript.failed}</p>}
          <LegacyNotesBanner
            key={JSON.stringify([userId, workspaceId, locationId])}
            canImport={role !== "viewer"}
            onImported={(rows) => setConversations((current) => rows.reduce(mergeConversation, current))}
            onExternalImport={() => void loadConversationList(locationId)}
            locale={locale}
            workspaceId={workspaceId}
            workspaceSlug={workspaceSlug}
            userId={userId}
            locationId={locationId}
            locationSlug={pickerLocationSlug}
          />

          {loadingConversation ? (
            <div className="studio-thread-region">
              <div className="studio-thread" aria-busy="true">
                <p className="studio-status" role="status">
                  <span className="studio-typing" aria-hidden="true"><span /><span /><span /></span>
                  <span>{t.status.reading}</span>
                </p>
              </div>
            </div>
          ) : (
            <StudioMessageThread
              locale={locale}
              workspaceSlug={workspaceSlug}
              locationSlug={pickerLocationSlug}
              conversationId={activeId}
              messages={messages}
              campaignTurn={campaign.turn}
              optimisticUser={optimisticUser}
              pending={pending}
              streaming={streaming}
              hasMore={hasMore}
              loadingEarlier={loadingEarlier}
              onLoadEarlier={() => void loadEarlier()}
              error={error}
              onRetry={retry}
              onRetryMessage={!readOnly && !readerDisabled ? (prompt) => void send(prompt, { preserveDraft: true }) : undefined}
              retryDisabled={invalidRetryDraft}
              canSaveVersions={canSaveVersions}
              brief={campaign.tail || (brief && (
                <StudioCampaignBrief
                  key={brief.resume?.requestId ?? "new"}
                  slot={slot}
                  workspaceSlug={workspaceSlug}
                  locationName={location?.name ?? workspaceName}
                  {...brief}
                  onCancel={mobileBrief ? () => {
                    closeMobileBrief()
                    setFocusKey(key => key + 1)
                  } : brief.onCancel}
                  onSwitchScope={() => {
                    locationSelect.current?.focus()
                    try { locationSelect.current?.showPicker?.() } catch { /* The focused native select remains usable. */ }
                  }}
                  onPlanInChat={message => {
                    if (mobileBrief) closeMobileBrief()
                    prepareStarter(message)
                  }}
                />
              ))}
              empty={
                <StudioEmptyState
                  locale={locale}
                  workspaceName={workspaceName}
                  chips={briefingScopeReady ? chips : []}
                  draftText={draftText}
                  hasEvidence={draft.evidence.length > 0 && !readOnly}
                  disabled={submitDisabled}
                  onStarter={prepareStarter}
                />
              }
            />
          )}

          {role === "viewer" && <p className="studio-role-note">{t.notices.viewer}</p>}
          {conversationReadOnly && <p className="studio-role-note">{t.notices.viewerShared}</p>}
          {!mobileBrief && (
            <>
              <StudioEvidencePicker
                key={JSON.stringify([workspaceId, pickerLocationSlug, newChatKey])}
                locale={locale}
                workspaceId={workspaceId}
                locationId={effectiveLocationId}
                selected={evidence}
                onAccessLost={revoke}
                onChange={setEvidence}
                disabled={submitDisabled || !!refinement}
                canUpload={role === "owner"}
              />
              <StudioComposer
                locale={locale}
                refinement={refinement}
                maxLength={refinement ? 240 : STUDIO_MESSAGE_MAX}
                value={refinement?.text ?? draftText}
                onChange={refinement?.onChange ?? setDraftText}
                onSend={refinement?.onSend ?? (() => void send(draftText))}
                onStop={stopTurn}
                streaming={streaming}
                disabled={composerDisabled}
                submitDisabled={submitDisabled}
                blockedNote={refinement?.note ?? blockedNote}
                onClearBlocked={aiBlocked ? () => setAiBlocked(null) : undefined}
                focusKey={!focusKey && (campaignOpen || draft.brief?.has("new")) ? undefined : focusKey}
                dictationContext={JSON.stringify([workspaceId, pickerLocationSlug, activeId, newChatKey, refinement?.versionId])}
              />
            </>
          )}
        </section>

        <StudioContextPanel locale={locale} summary={briefingScopeReady ? contextSummary : null} open={contextOpen} onClose={closeContext} focusOnOpen={contextOpen} newActionHref={canSaveVersions && pickerLocationSlug !== "all" ? `/${locale}/owner/${workspaceSlug}/actions/new?location=${encodeURIComponent(pickerLocationSlug)}` : undefined} actionHrefBase={`/${locale}/owner/${workspaceSlug}/actions`} actionLocation={pickerLocationSlug} />
      </div>
      {shareOpen && activeConversation && (
        <StudioShareDialog locale={locale} workspaceId={workspaceId} conversationId={activeConversation.id} onAccessLost={revoke} onClose={() => setShareOpen(false)} returnFocusRef={moreSummaryRef} />
      )}
      <button type="button" className="studio-overlay" aria-label={t.rail.close} tabIndex={-1} onClick={() => { setRailOpen(false); closeContext() }} />
    </div>
  )
}
