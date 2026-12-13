"use client"

import Link from "next/link"
import { createContext, useContext, useEffect, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from "react"

import type { PrototypeLocale } from "@/lib/copy"
import { studioText } from "@/lib/studio/copy"
import type { StudioCitationRef } from "@/lib/studio/types"

export type StudioDraft = {
  message: string
  evidence: StudioCitationRef[]
  // Future campaign controls update just their own field. Sending an ordinary
  // message must never clear or submit either of these inputs.
  brief?: Readonly<Record<string, string>>
  refinement?: { versionId: string; text: string }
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
    restrict(userId: string, workspaceId: string, permitted: Set<string | null>) {
      for (const { slot } of slots.values()) {
        if (slot.userId !== userId || slot.workspaceId !== workspaceId || !permitted.has(slot.locationId)) forget(slot)
      }
    },
    update(slot: DraftSlot, patch: Partial<StudioDraft>) {
      const draft = { ...read(slot), ...patch }
      if (!draft.message && !draft.evidence.length && !draft.brief && !draft.refinement) {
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

export function StudioDraftProvider({ locale, workspaceSlug, children }: {
  locale: PrototypeLocale; workspaceSlug: string; children: ReactNode
}) {
  const [session] = useState(createSession)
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
      if (!window.confirm(warnings[locale].leave)) event.preventDefault()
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
  return <DraftContext.Provider value={session}>{children}</DraftContext.Provider>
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

export function StudioUnavailable({ locale, workspaceSlug }: { locale: PrototypeLocale; workspaceSlug: string }) {
  const session = useContext(DraftContext)
  useLayoutEffect(() => { session?.clear() }, [session])
  const t = studioText(locale)
  return (
    <section className="studio-main">
      <p role="alert">{t.errors.not_found}</p>
      <Link href={`/${locale}/owner/${workspaceSlug}`}>{t.header.back}</Link>
    </section>
  )
}
