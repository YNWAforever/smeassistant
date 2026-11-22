"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { ArrowLeft, Download, FileText, Menu, MoreHorizontal, PanelRight, Plus, Share2 } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type { PrototypeLocale } from "@/lib/copy"
import {
  archiveStudioConversation,
  conversationTitleFromMessage,
  createLocalUserMessage,
  createStudioConversation,
  downloadStudioTranscript,
  isRetryableStudioFailure,
  listStudioConversations,
  readStudioConversation,
  renameStudioConversation,
  streamStudioMessage,
} from "@/lib/studio/client"
import { studioText } from "@/lib/studio/copy"
import { STUDIO_MESSAGE_MAX } from "@/lib/studio/types"
import type {
  StudioCitationRef,
  StudioContextSummary,
  StudioConversation,
  StudioMessage,
  StudioPromptChip,
  StudioStreamStage,
} from "@/lib/studio/types"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"

import { StudioComposer } from "./composer"
import { StudioContextPanel } from "./context-panel"
import { StudioConversationRail } from "./conversation-rail"
import { StudioEmptyState } from "./empty-state"
import { StudioEvidencePicker } from "./evidence-picker"
import { LegacyNotesBanner } from "./legacy-notes-banner"
import { StudioMessageThread, type StudioThreadError } from "./message-thread"
import { StudioShareDialog } from "./share-dialog"
import { studioBlockedText, studioErrorText } from "./studio-errors"

export type StudioViewProps = {
  locale: PrototypeLocale
  workspaceId: string
  workspaceName: string
  workspaceSlug: string
  userId: string
  role: WorkspaceRole
  locationSlug: string
  locations: Array<{ id: string; slug: string; name: string }>
  conversations: StudioConversation[]
  activeConversationId: string | null
  initialMessages: StudioMessage[]
  initialHasMore: boolean
  contextSummary: StudioContextSummary | null
  chips: StudioPromptChip[]
  /** The workspace's IANA timezone; the rail groups recency headers by it. */
  timezone?: string
}

type AiBlocked = "ai_paused" | "ai_unavailable"
type Recovery = { conversationId: string; afterSeq: number; text: string; savedUserId: string | null; failureMessage?: string }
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
  return list.some((entry) => entry.id === conversation.id)
    ? list.map((entry) => (entry.id === conversation.id ? conversation : entry))
    : [conversation, ...list]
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
export function StudioView({
  locale,
  workspaceId,
  workspaceName,
  workspaceSlug,
  userId,
  role,
  locationSlug: initialLocationSlug,
  locations,
  conversations: initialConversations,
  activeConversationId: initialActiveId,
  initialMessages,
  initialHasMore,
  contextSummary,
  chips,
  timezone,
}: StudioViewProps) {
  const t = studioText(locale)
  const router = useRouter()
  const canSaveVersions = role === "owner" || role === "manager"

  const [conversations, setConversations] = useState<StudioConversation[]>(initialConversations)
  const listRequest = useRef(0)
  const [listState, setListState] = useState<"ready" | "loading" | "failed">("ready")
  const [activeId, setActiveId] = useState<string | null>(initialActiveId)
  const [messages, setMessages] = useState<StudioMessage[]>(initialMessages)
  const [hasMore, setHasMore] = useState(initialHasMore)
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [loadingConversation, setLoadingConversation] = useState(false)
  const [locationSlug, setLocationSlug] = useState(initialLocationSlug)
  const [draftText, setDraftText] = useState("")
  const [evidence, setEvidence] = useState<StudioCitationRef[]>([])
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
  // A successful turn whose intervening-history read failed; the next turn in
  // the same conversation retries that hole so Load earlier cannot skip it.
  const pendingGapRef = useRef<{ conversationId: string; afterSeq: number } | null>(null)
  const moreSummaryRef = useRef<HTMLElement>(null)
  // Every navigation or new turn owns its asynchronous results. A stopped
  // request may still settle after the owner starts another discussion.
  const operationRef = useRef(0)
  // The selected id as of the latest commit, for archive completions that land
  // after the owner has already navigated away from the archived conversation.
  const activeIdRef = useRef<string | null>(initialActiveId)
  useLayoutEffect(() => {
    activeIdRef.current = activeId
  }, [activeId])
  // Conversations archived during this mount. A list read that started before
  // the PATCH can resolve with an older "active" snapshot; this memory stops it
  // from re-adding the row to the rail.
  const archivedConversationIds = useRef(new Set<string>())

  function beginOperation() {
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

  useEffect(() => () => {
    operationRef.current += 1
    listRequest.current += 1
    abortRef.current?.abort()
  }, [])

  const locationId = locations.find((location) => location.slug === locationSlug)?.id ?? null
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
  // Sends and evidence follow the active conversation, never the branch the page
  // was first rendered in: if a stale initial prop (or a creation response) puts
  // the thread in another scope, that scope still owns this turn's location.
  const effectiveLocationId = activeConversation ? activeConversation.locationId : locationId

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

  async function exportTranscript() {
    if (!activeConversation || transcriptState === "exporting") return
    const request = ++transcriptRequest.current
    setTranscriptState("exporting")
    const result = await downloadStudioTranscript(workspaceId, activeConversation.id, locale)
    if (request === transcriptRequest.current) setTranscriptState(result.ok ? "idle" : "failed")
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

  function syncUrl(next: { chat?: string | null; location?: string }) {
    if (typeof window === "undefined") return
    const url = new URL(window.location.href)
    if (next.location !== undefined) url.searchParams.set("location", next.location)
    if (next.chat !== undefined) {
      if (next.chat) {
        url.searchParams.set("chat", next.chat)
        url.searchParams.delete("new")
      } else {
        url.searchParams.delete("chat")
        url.searchParams.set("new", "1")
        url.searchParams.delete("ask")
        url.searchParams.delete("action")
      }
    }
    // Pass null, not history.state: Next 16's patched replaceState treats its
    // own __NA state object as an internal navigation and would skip syncing
    // the router URL, letting a later refresh/HMR restore stale params.
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`)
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
      const { messages: page, hasMore: more } = detail.data
      pages.push(page)
      const first = page[0]
      if (!more || (first && first.seq <= afterSeq + 1)) break
      if (!first || first.seq >= beforeSeq) return { kind: "failed", code: "unavailable" }
      beforeSeq = first.seq
      detail = await readStudioConversation(workspaceId, conversationId, { beforeSeq: first.seq })
      if (operation !== operationRef.current) return { kind: "stale" }
    }
    if (!detail.ok) return { kind: "failed", code: detail.code }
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
    setConversations((current) => archivedConversationIds.current.has(interval.conversation.id) ? current : mergeConversation(current, interval.conversation))
  }

  async function reconcile(recovery: Recovery, operation: number) {
    setRecovering(true)
    const interval = await readConversationInterval(recovery.conversationId, recovery.afterSeq, operation)
    if (interval.kind === "stale") return
    setRecovering(false)
    restoreTurnFocus()
    setRetryIntent({ kind: "recover", ...recovery })
    if (interval.kind === "failed") {
      if (!recovery.savedUserId) setDraftText((current) => current || recovery.text)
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
      setDraftText((current) => current === recovery.text ? "" : current)
    }
    if (user && latest[index + 1]?.role === "assistant") {
      setError(null)
      setRetryIntent(null)
      return
    }
    // A missing acknowledgement is not proof of rollback. Read history again
    // on recovery; never automatically append a second copy of this question.
    const ambiguous = !recovery.savedUserId && latest.some((message) => message.role === "user" && message.content === recovery.text && message.seq > recovery.afterSeq)
    if (!user && !recovery.savedUserId) setDraftText((current) => current || recovery.text)
    setError({
      code: "stream",
      message: ambiguous ? t.message.ambiguousRecovery : t.message.responsePending,
      retryable: true,
      retryLabel: t.message.checkResponse,
    })
  }

  async function send(text: string) {
    const content = text.trim()
    if (!content || content.length > STUDIO_MESSAGE_MAX || composerDisabled) return
    const operation = beginOperation()
    setError(null)
    setAiBlocked(null)
    setRetryIntent(null)
    setSending(true)

    let conversationId = activeId
    // The thread that receives this turn owns the location sent with it; only a
    // brand-new conversation falls back to the picker's current scope.
    let turnLocationId = effectiveLocationId
    if (!conversationId) {
      const created = await createStudioConversation(workspaceId, locationId)
      if (operation !== operationRef.current) return
      if (!created.ok) {
        setSending(false)
        setDraftText(content)
        setRetryIntent({ kind: "send" })
        setError({ code: created.code, message: studioErrorText(t, created.code), retryable: isRetryableStudioFailure(created.code) })
        return
      }
      conversationId = created.data.id
      // The creation response is authoritative for the new thread's scope, even
      // when the server placed it more broadly/narrowly than the picker asked.
      const createdScope = created.data.locationId === null
        ? "all"
        : locations.find((location) => location.id === created.data.locationId)?.slug ?? null
      turnLocationId = created.data.locationId
      setConversations((current) => mergeConversation(current, created.data))
      setActiveId(created.data.id)
      setMessages([])
      setHasMore(false)
      if (createdScope !== null && createdScope !== locationSlug) {
        setLocationSlug(createdScope)
        syncUrl({ chat: created.data.id, location: createdScope })
        void loadConversationList(created.data.locationId)
        router.refresh()
      } else {
        syncUrl({ chat: created.data.id })
      }
    }

    const baseSeq = messages.reduce((max, message) => Math.max(max, message.seq), 0)
    const optimistic = createLocalUserMessage(conversationId, content, baseSeq + 1)
    setOptimisticUser(optimistic)
    setPending({ stage: "reading", text: "" })
    setStreaming(true)
    setSending(false)
    setDraftText("")

    const controller = new AbortController()
    abortRef.current = controller
    let savedUserId: string | null = null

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
      },
      {
        signal: controller.signal,
        locale,
        onEvent: (event) => {
          if (operation !== operationRef.current) return
          if (event.type === "status") {
            setPending((current) => ({ stage: event.stage, text: current?.text ?? "" }))
            return
          }
          if (event.type === "user") {
            const saved = event.message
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
            setPending(null)
            setMessages((current) => mergeMessage(current, event.message))
            setConversations((current) => archivedConversationIds.current.has(event.conversation.id) ? current : mergeConversation(current, event.conversation))
          }
        },
      },
    )

    if (operation !== operationRef.current) return
    abortRef.current = null
    setStreaming(false)
    setPending(null)
    setSending(false)
    // Restore only focus owned by this turn, never an overlay or another control.
    restoreTurnFocus()

    if (result.ok) {
      setRetryIntent(null)
      // A gap was already marked synchronously from the user event. Reuse
      // recovery (with this turn's acknowledged id) to bridge it; a failed read
      // surfaces the normal check-response banner instead of being forgotten.
      const gap = pendingGapRef.current
      if (gap && gap.conversationId === conversationId) {
        await reconcile({ conversationId, afterSeq: gap.afterSeq, text: content, savedUserId, failureMessage: t.message.historyLoadFailed }, operation)
      }
      return
    }

    // A busy refusal did not accept this new question. Keep its text without
    // treating an arbitrary timer as proof that the server finished.
    if (result.code === "conversation_busy") {
      setOptimisticUser(null)
      setDraftText(content)
      setRetryIntent(null)
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: false })
      return
    }

    const providerRefused = result.code === "ai_paused" || result.code === "ai_unavailable"
    if (savedUserId || result.code === "aborted" || result.code === "network" || result.code === "stream" || (result.status >= 500 && !providerRefused)) {
      setOptimisticUser(null)
      await reconcile({ conversationId, afterSeq: baseSeq, text: content, savedUserId }, operation)
      return
    }

    // A definite pre-write refusal can be retried as a new submission.
    setOptimisticUser(null)
    setDraftText(content)
    setRetryIntent({ kind: "send" })
    if (result.code === "ai_paused" || result.code === "ai_unavailable") setAiBlocked(result.code)
    setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
  }

  function stopTurn() {
    abortRef.current?.abort()
    abortRef.current = null
    setStreaming(false)
    setPending(null)
    setOptimisticUser(null)
    restoreTurnFocus()
  }

  const invalidRetryDraft = retryIntent?.kind === "send" && (!draftText.trim() || draftText.length > STUDIO_MESSAGE_MAX)

  function retry() {
    if (recovering || streaming || sending || loadingConversation || loadingEarlier || invalidRetryDraft) return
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
      restoreTurnFocus()
      setRetryIntent({ kind: "select", conversationId })
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      return
    }
    resetTranscript()
    setAiBlocked(null)
    setShareOpen(false)
    pendingGapRef.current = null
    setActiveId(result.data.conversation.id)
    setMessages(result.data.messages)
    setHasMore(result.data.hasMore)
    // Leaving the previous conversation also retires a cached archived row that
    // was only kept because it was on screen; the newly selected conversation
    // stays visible even when it is itself an archived (read-only) bookmark.
    setConversations((current) => mergeConversation(current, result.data.conversation).filter(
      (conversation) => conversation.status !== "archived" || conversation.id === result.data.conversation.id,
    ))
    setOptimisticUser(null)
    setPending(null)
    setDraftText("")
    setEvidence([])
    setNewChatKey((key) => key + 1)
    const nextScope = conversationScopeSlug(result.data.conversation)
    if (nextScope !== null && nextScope !== locationSlug) {
      setLocationSlug(nextScope)
      setConversations([result.data.conversation])
      void loadConversationList(result.data.conversation.locationId)
      syncUrl({ chat: result.data.conversation.id, location: nextScope })
      // Re-fetch the briefing/chips for the conversation's scope.
      router.refresh()
    } else {
      syncUrl({ chat: result.data.conversation.id })
    }
    setRailOpen(false)
    setFocusKey((key) => key + 1)
  }

  function newConversation() {
    if (streaming || sending) return
    beginOperation()
    // Starting over also replaces an unsaved draft whose activeId is still null.
    setNewChatKey((key) => key + 1)
    resetTranscript()
    setAiBlocked(null)
    setShareOpen(false)
    pendingGapRef.current = null
    setActiveId(null)
    setMessages([])
    setHasMore(false)
    setOptimisticUser(null)
    setPending(null)
    setError(null)
    setRetryIntent(null)
    setDraftText("")
    setEvidence([])
    // The archived conversation kept its row only while it was on screen. Once a
    // fresh chat replaces it, the normal rail must not list it (the server list
    // would not either) until its bookmark is opened again.
    setConversations((current) => current.filter((conversation) => conversation.status !== "archived"))
    syncUrl({ chat: null })
    setRailOpen(false)
    setFocusKey((key) => key + 1)
  }

  async function loadConversationList(scopedId: string | null) {
    const request = ++listRequest.current
    setListState("loading")
    const result = await listStudioConversations(workspaceId, scopedId)
    if (listRequest.current !== request) return
    if (!result.ok) {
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
        ...result.data.filter((row) => !known.has(row.id) && row.status !== "archived" && !archivedConversationIds.current.has(row.id)),
      ]
    })
    setListState("ready")
  }

  function changeLocation(slug: string) {
    if (streaming || sending) return
    beginOperation()
    setConversations([])
    setEvidence([])
    setContextOpen(false)
    setLocationSlug(slug)
    resetTranscript()
    setAiBlocked(null)
    setShareOpen(false)
    pendingGapRef.current = null
    setActiveId(null)
    setMessages([])
    setHasMore(false)
    setOptimisticUser(null)
    setPending(null)
    setError(null)
    setRetryIntent(null)
    setDraftText("")
    syncUrl({ location: slug, chat: null })
    setRailOpen(false)
    const scopedId = locations.find((location) => location.slug === slug)?.id ?? null
    void loadConversationList(scopedId)
    // The page's server data is scoped by `?location=`: refresh so the briefing,
    // chips match the newly selected scope.
    router.refresh()
  }

  function applySuggestedMessage(message: string) {
    if (composerDisabled) return
    if (draftText.trim()) {
      setDraftText((current) => current.trim() ? `${message}\n\n${current}` : message)
      setFocusKey((key) => key + 1)
      return
    }
    void send(message)
  }

  async function archiveConversation(conversationId: string): Promise<boolean> {
    if (streaming || sending) return false
    const operation = operationRef.current
    const result = await archiveStudioConversation(workspaceId, conversationId)
    if (!result.ok) {
      // A failure that settles after the owner navigated on must not cover the
      // conversation they moved to; the retry intent is also stale.
      if (operation === operationRef.current) {
        setRetryIntent({ kind: "archive", conversationId })
        setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      }
      return false
    }
    // Remember the id before touching the rail: an in-flight list read may still
    // hold the pre-archive snapshot and must not resurrect the row as active.
    archivedConversationIds.current.add(conversationId)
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
    if (!result.ok || request !== listRequest.current || archivedConversationIds.current.has(conversationId)) return null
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
      setRetryIntent({ kind: "history" })
      setError({ code: result.code, message: studioErrorText(t, result.code), retryable: isRetryableStudioFailure(result.code) })
      return
    }
    setMessages((current) => {
      const known = new Set(current.map((message) => message.id))
      return [...result.data.messages.filter((message) => !known.has(message.id)), ...current]
    })
    setHasMore(result.data.hasMore)
  }

  const blockedNote = archived ? t.notices.archived : aiBlocked ? studioBlockedText(t, aiBlocked) : null
  const conversationReadOnly = activeConversation?.accessRole === "viewer"
  const composerDisabled = streaming || sending || recovering || loadingConversation || archived || conversationReadOnly
  const homeHref = `/${locale}/owner/${workspaceSlug}?location=${encodeURIComponent(locationSlug)}`
  const notesHref = `/${locale}/owner/${workspaceSlug}/conversation/notes?location=${encodeURIComponent(locationSlug)}`

  return (
    <div className="studio-root" data-rail={railOpen ? "open" : "closed"} data-context-drawer={contextOpen ? "open" : "closed"}>
      <div className="studio-layout">
        <StudioConversationRail
          key={JSON.stringify([workspaceId, locationSlug])}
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
                  <select value={pickerLocationSlug} onChange={(event) => changeLocation(event.target.value)} disabled={streaming || sending} aria-label={t.context.location}>
                    {locations.map((location) => (
                      <option key={location.id} value={location.slug}>{location.name}</option>
                    ))}
                    <option value="all">{workspaceName}</option>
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
                  {activeConversation?.accessRole === "owner" && !archived && (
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
            locationSlug={locationSlug}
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
              locationSlug={locationSlug}
              conversationId={activeId}
              messages={messages}
              optimisticUser={optimisticUser}
              pending={pending}
              streaming={streaming}
              hasMore={hasMore}
              loadingEarlier={loadingEarlier}
              onLoadEarlier={() => void loadEarlier()}
              error={error}
              onRetry={retry}
              retryDisabled={invalidRetryDraft}
              canSaveVersions={canSaveVersions}
              empty={
                <StudioEmptyState
                  locale={locale}
                  workspaceName={workspaceName}
                  chips={briefingScopeReady ? chips : []}
                  disabled={composerDisabled}
                  onStarter={applySuggestedMessage}
                />
              }
            />
          )}

          {role === "viewer" && <p className="studio-role-note">{t.notices.viewer}</p>}
          {conversationReadOnly && <p className="studio-role-note">{t.notices.viewerShared}</p>}
          <StudioEvidencePicker
            key={JSON.stringify([workspaceId, pickerLocationSlug, newChatKey])}
            locale={locale}
            workspaceId={workspaceId}
            locationId={effectiveLocationId}
            selected={evidence}
            onChange={setEvidence}
            disabled={composerDisabled}
            canUpload={role === "owner"}
          />
          <StudioComposer
            locale={locale}
            value={draftText}
            onChange={setDraftText}
            onSend={() => void send(draftText)}
            onStop={stopTurn}
            streaming={streaming}
            disabled={composerDisabled}
            blockedNote={blockedNote}
            onClearBlocked={aiBlocked ? () => setAiBlocked(null) : undefined}
            focusKey={focusKey}
            dictationContext={JSON.stringify([workspaceId, locationSlug, activeId, newChatKey])}
          />
        </section>

        <StudioContextPanel locale={locale} summary={briefingScopeReady ? contextSummary : null} open={contextOpen} onClose={closeContext} focusOnOpen={contextOpen} newActionHref={canSaveVersions && locationSlug !== "all" ? `/${locale}/owner/${workspaceSlug}/actions/new?location=${encodeURIComponent(locationSlug)}` : undefined} actionHrefBase={`/${locale}/owner/${workspaceSlug}/actions`} actionLocation={locationSlug} />
      </div>
      {shareOpen && activeConversation && (
        <StudioShareDialog locale={locale} workspaceId={workspaceId} conversationId={activeConversation.id} onClose={() => setShareOpen(false)} returnFocusRef={moreSummaryRef} />
      )}
      <button type="button" className="studio-overlay" aria-label={t.rail.close} tabIndex={-1} onClick={() => { setRailOpen(false); closeContext() }} />
    </div>
  )
}
