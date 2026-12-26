"use client"

import Link from "next/link"
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react"

import type { PrototypeLocale } from "@/lib/copy"
import { clearExportIntents, type MutationActor } from "@/lib/workspace/client"
import { EXPECTED_ACTOR } from "@/lib/workspace/expected-actor"
import { studioText } from "@/lib/studio/copy"
import type { CampaignCommand, StudioCitationRef } from "@/lib/studio/types"

type BriefEdits = Readonly<Record<string, string>>

export type StudioDraft = {
  message: string
  evidence: StudioCitationRef[]
  // A chat may contain several requests. Keep their edits in the same
  // conversation slot so losing access clears them all together.
  brief?: ReadonlyMap<string, BriefEdits>
  refinement?: { requestId: string; versionId: string; versionNo: number; text: string }
  // Keep the recovery key in this member's chat even if they navigate away
  // before a response arrives. It never grants access to a version or brief.
  campaignRequest?: { command: CampaignCommand; actionId: string; afterSeq: number; sourceKey?: string; refinement?: boolean }
}

export type DraftSlot = {
  userId: string
  workspaceId: string
  locationId: string | null
  conversationId: string | null
  label: string
  locale: PrototypeLocale
}

const EMPTY: StudioDraft = { message: "", evidence: [] }
const MAX_DRAFTS = 10
const warnings = {
  en: {
    discard: (name: string) => `Discard unsent changes in “${name}”?`,
    leave: "Leave this workspace and discard unsent changes in Studio?",
  },
  "zh-HK": {
    discard: (name: string) => `放棄「${name}」未送出嘅內容？`,
    leave: "離開呢個工作區，放棄 Kinnso 入面未送出嘅內容？",
  },
  "zh-TW": {
    discard: (name: string) => `要捨棄「${name}」中尚未送出的內容嗎？`,
    leave: "要離開這個工作區並捨棄 Kinnso 中尚未送出的內容嗎？",
  },
}

// Null chat is one stable new-draft slot per scope. A remount, rail change or
// failed first send must not mint a second key for the same unsent work.
function key({ userId, workspaceId, locationId, conversationId }: DraftSlot) {
  return JSON.stringify([userId, workspaceId, locationId, conversationId])
}

function createSession() {
  const slots = new Map<string, { slot: DraftSlot; draft: StudioDraft }>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())
  const read = (slot: DraftSlot) => slots.get(key(slot))?.draft ?? EMPTY
  function forget(slot: DraftSlot) {
    if (slots.delete(key(slot))) notify()
  }
  function clear() {
    slots.clear()
    notify()
  }
  return {
    read, forget, clear,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    dirty: () => slots.size > 0,
    confirmDiscard(slot: DraftSlot) {
      const entry = slots.get(key(slot))
      return !entry || window.confirm(warnings[slot.locale].discard(entry.slot.label))
    },
    // A new authorization snapshot invalidates drafts from another identity
    // and any location no longer present in the permitted set.
    restrict(userId: string, workspaceId: string, permitted: Set<string | null>, campaigns: boolean) {
      for (const { slot, draft } of slots.values()) {
        if (slot.userId !== userId || slot.workspaceId !== workspaceId || !permitted.has(slot.locationId)) forget(slot)
        else if (!campaigns && (draft.refinement || draft.brief || draft.campaignRequest)) {
          this.update(slot, { refinement: undefined, brief: undefined, campaignRequest: undefined })
        }
      }
    },
    update(slot: DraftSlot, patch: Partial<StudioDraft>) {
      const draft = { ...read(slot), ...patch }
      if (!draft.message && !draft.evidence.length && !draft.brief && !draft.refinement && !draft.campaignRequest) {
        forget(slot)
        return
      }
      const id = key(slot)
      if (!slots.has(id) && slots.size === MAX_DRAFTS) {
        const oldest = slots.values().next().value!
        if (!window.confirm(warnings[slot.locale].discard(oldest.slot.label))) return
        slots.delete(key(oldest.slot))
      }
      slots.set(id, { slot, draft })
      notify()
    },
    bindConversation(slot: DraftSlot, conversationId: string) {
      const entry = slots.get(key(slot))
      if (!entry) return
      const saved = { ...slot, conversationId }
      slots.delete(key(slot))
      slots.set(key(saved), { slot: saved, draft: entry.draft })
      notify()
    },
  }
}

const DraftContext = createContext<ReturnType<typeof createSession> | null>(null)

const ActorContext = createContext<MutationActor | undefined>(undefined)

/** Standalone controls outside a signed-in workspace keep their original call shape. */
export function useMutationActorArgs(): [actor?: MutationActor] {
  const actor = useContext(ActorContext)
  return actor ? [actor] : []
}

function confirmDeparture(session: ReturnType<typeof createSession> | null, locale: PrototypeLocale) {
  return !session?.dirty() || window.confirm(warnings[locale].leave)
}

/** Programmatic navigations have no anchor click for the provider to guard. */
export function useConfirmStudioDeparture(locale: PrototypeLocale) {
  const session = useContext(DraftContext)
  return () => confirmDeparture(session, locale)
}

function historyEntry() {
  const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } } }).navigation
  return { href: window.location.href, state: window.history.state, index: navigation?.currentEntry?.index }
}

export function StudioDraftProvider({ locale, workspaceSlug, userId, workspaceId, refreshServerState, children }: {
  locale: PrototypeLocale; workspaceSlug: string; userId?: string; workspaceId?: string
  refreshServerState?: () => void; children: ReactNode
}) {
  const [session] = useState(createSession)
  const [revoked, setRevoked] = useState(false)
  const revoke = useCallback(() => {
    session.clear()
    clearExportIntents()
    setRevoked(true)
  }, [session])
  useEffect(() => {
    const clear = () => { if (userId) clearExportIntents() }
    window.addEventListener("pagehide", clear)
    return () => { window.removeEventListener("pagehide", clear); clear() }
  }, [userId])
  useEffect(() => {
    if (!workspaceId || !userId || revoked) return
    const headers = { [EXPECTED_ACTOR]: userId }
    const url = `/api/studio/conversations?workspaceId=${encodeURIComponent(workspaceId)}`
    let activeCheck: AbortController | undefined
    let lastRefresh = 0
    async function revalidate() {
      if (document.visibilityState === "hidden") return
      // A previous request may have been authenticated before another tab
      // changed accounts. Each return must check the current session.
      activeCheck?.abort()
      const controller = new AbortController()
      activeCheck = controller
      try {
        const response = await fetch(url, { method: "HEAD", cache: "no-store", credentials: "same-origin",
          headers, signal: controller.signal })
        if (!controller.signal.aborted && [401, 403, 404].includes(response.status)) revoke()
        if (!controller.signal.aborted && response.status === 204 &&
            response.headers.get("X-Sme-Campaign-Enabled") === "false" &&
            Date.now() - lastRefresh > 250) {
          // The identity is unchanged, but the server no longer offers this
          // feature to the workspace. Refresh the server projection so an old
          // enabled tab cannot retain the campaign entry.
          lastRefresh = Date.now()
          refreshServerState?.()
        }
      } catch {
        // A network outage does not prove a change of account. Mutations
        // still require the mounted member to match the authenticated actor.
      } finally {
        if (activeCheck === controller) activeCheck = undefined
      }
    }
    window.addEventListener("focus", revalidate)
    document.addEventListener("visibilitychange", revalidate)
    return () => {
      activeCheck?.abort()
      window.removeEventListener("focus", revalidate)
      document.removeEventListener("visibilitychange", revalidate)
    }
  }, [refreshServerState, revoke, revoked, userId, workspaceId])

  // The shell renders again on App Router path/query changes. Remember each
  // committed entry, including chat changes made with replaceState.
  useLayoutEffect(() => {
    const base = `/${locale}/owner/${workspaceSlug}`
    const inside = (path: string) => path === base || path.startsWith(base + "/")
    let previous = historyEntry()
    function traverse(event: PopStateEvent) {
      const next = historyEntry()
      if (inside(window.location.pathname) || confirmDeparture(session, locale)) {
        previous = next
        return
      }
      // popstate fires after the URL changes. Stop the router before it
      // unmounts this workspace and undo the traversal in either direction.
      event.stopImmediatePropagation()
      if (previous.index !== undefined && next.index !== undefined && previous.index !== next.index) {
        window.history.go(previous.index - next.index)
      } else {
        // Older browsers expose no traversal direction. Restore the prior
        // route with its original router state, never draft data.
        window.history.pushState(previous.state, "", previous.href)
      }
    }
    window.addEventListener("popstate", traverse, true)
    return () => window.removeEventListener("popstate", traverse, true)
  })
  useEffect(() => {
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!session.dirty()) return
      event.preventDefault()
      event.returnValue = true
    }
    function leaveWorkspace(event: MouseEvent) {
      if (!session.dirty() || event.defaultPrevented || event.button !== 0 ||
          event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null
      if (!(link instanceof HTMLAnchorElement) || link.target === "_blank" || link.hasAttribute("download")) return
      const base = `/${locale}/owner/${workspaceSlug}`
      if (link.origin !== window.location.origin || link.pathname === base || link.pathname.startsWith(base + "/")) return
      if (!confirmDeparture(session, locale)) event.preventDefault()
    }
    window.addEventListener("beforeunload", beforeUnload)
    window.addEventListener("pagehide", session.clear)
    document.addEventListener("click", leaveWorkspace, true)
    return () => {
      window.removeEventListener("beforeunload", beforeUnload)
      window.removeEventListener("pagehide", session.clear)
      document.removeEventListener("click", leaveWorkspace, true)
    }
  }, [locale, session, workspaceSlug])
  if (revoked) return <StudioUnavailable locale={locale} workspaceSlug={workspaceSlug} reload />
  return <ActorContext.Provider value={userId ? { userId, revoke } : undefined}>
    <DraftContext.Provider value={session}>{children}</DraftContext.Provider>
  </ActorContext.Provider>
}

/** Standalone Studio surfaces use the same lifetime rules as the shell. */
export function StudioDraftBoundary(props: Parameters<typeof StudioDraftProvider>[0]) {
  const session = useContext(DraftContext)
  return session ? props.children : <StudioDraftProvider {...props} />
}

export function useStudioDraft(slot: DraftSlot) {
  const session = useContext(DraftContext)!
  const draft = useSyncExternalStore(session.subscribe, () => session.read(slot), () => EMPTY)
  return { session, draft }
}

const RevokeReview = createContext<(() => void) | null>(null)

/** A review and its chat share one access decision. Dismissing a review
 * normally unmounts this boundary without clearing the workspace drafts. */
export function StudioReviewBoundary({ children, locale, workspaceSlug }: {
  children: ReactNode; locale: PrototypeLocale; workspaceSlug: string
}) {
  const [revoked, setRevoked] = useState(false)
  const revoke = useCallback(() => setRevoked(true), [])
  if (revoked) return <StudioUnavailable locale={locale} workspaceSlug={workspaceSlug} />
  return <RevokeReview.Provider value={revoke}>{children}</RevokeReview.Provider>
}

export function useRevokeStudioReview() {
  return useContext(RevokeReview)
}

export function StudioUnavailable({ locale, workspaceSlug, reload = false }: {
  locale: PrototypeLocale; workspaceSlug: string; reload?: boolean
}) {
  const session = useContext(DraftContext)
  const revoke = useRevokeStudioReview()
  useLayoutEffect(() => {
    // The shared fallback outside the provider clears the session once,
    // after both the reader and the editor have been removed.
    if (revoke) revoke()
    else session?.clear()
  }, [revoke, session])
  const t = studioText(locale)
  const home = `/${locale}/owner/${workspaceSlug}`
  return (
    <section className="studio-main">
      <p role="alert">{t.errors.not_found}</p>
      {/* Client navigation would retain the revoked workspace layout. */}
      {reload ? <a href={home}>{t.header.back}</a> : <Link href={home}>{t.header.back}</Link>}
    </section>
  )
}
