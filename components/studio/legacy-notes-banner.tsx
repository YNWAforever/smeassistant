"use client"

import Link from "next/link"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type { PrototypeLocale } from "@/lib/copy"
import { legacyNotesCopy, legacyNotesText } from "@/lib/copy-legacy-notes"
import { importStudioConversationsBulk } from "@/lib/studio/client"
import type { StudioConversation } from "@/lib/studio/types"
import {
  conversationImportsKey,
  hasSessionOnlyConversationImports,
  persistSessionConversationImports,
  readConversationImports,
  readUnimportedConversationThreads,
  saveConversationImports,
} from "@/lib/workspace/conversation-imports"
import { conversationScopeKey, type LocalThread } from "@/lib/workspace/conversation-store"

/**
 * One-time bridge from the retired workbench. It only reads browser storage
 * after mount, imports on an explicit click and never removes the local copy.
 * The same review/import screen remains at /conversation/notes for anyone who
 * dismisses this banner.
 *
 * The banner is bound to exactly one account/workspace/location scope. A scope
 * change (branch switch, another account) hides the previous scope's threads
 * immediately, and an import that settles after this instance unmounted never
 * calls `onImported`: the rail for the new scope must not receive the old
 * branch's conversations.
 */
export function LegacyNotesBanner({
  locale,
  workspaceId,
  workspaceSlug,
  userId,
  locationId,
  locationSlug,
  onImported,
  onExternalImport,
  canImport = true,
}: {
  locale: PrototypeLocale
  workspaceId: string
  workspaceSlug: string
  userId: string
  locationId: string | null
  locationSlug: string
  /** Publish newly imported conversations to the rail without a reload. */
  onImported: (conversations: StudioConversation[]) => void
  /**
   * Another tab added mappings for this same scope. The parent re-reads the
   * server-backed rail (it owns the scope guard); the banner itself still does
   * not claim rows it never received.
   */
  onExternalImport?: () => void
  /**
   * The import routes require a manager or owner. Viewers see the notes page
   * instead of a banner whose only action would fail with 403.
   */
  canImport?: boolean
}) {
  const copy = legacyNotesCopy[locale]
  const scope = { userId, workspaceId, locationId: locationId ?? "all" }
  const scopeKey = conversationScopeKey(scope)
  const initial = { key: scopeKey, threads: null as LocalThread[] | null, busy: false, failed: false, storageFailed: false, limited: false, imported: 0 }
  // One state object keyed by scope: if a parent ever reuses this instance for
  // a new scope (instead of remounting it), stale threads can never render for
  // the new branch while the new scope is still loading.
  const [state, setState] = useState(initial)
  const current = state.key === scopeKey ? state : initial
  const mounted = useRef(true)
  const scopeAtRender = useRef(scopeKey)
  // Latest callbacks without re-registering the storage listener; refs are
  // written in effects (never during render) and the map is last seen so a
  // passive tab only asks for a rail refresh when another tab added a mapping.
  const externalImportRef = useRef(onExternalImport)
  const importsRef = useRef<Record<string, string>>({})

  useEffect(() => {
    scopeAtRender.current = scopeKey
  }, [scopeKey])

  useEffect(() => {
    externalImportRef.current = onExternalImport
  }, [onExternalImport])

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    // Defer the storage read so the first paint is unchanged and the effect
    // does not synchronously enqueue a render during hydration.
    const timer = window.setTimeout(() => {
      if (!cancelled) {
        try {
          const { threads, imports } = readUnimportedConversationThreads(window.localStorage, scope, window.sessionStorage)
          importsRef.current = imports
          setState({ key: scopeKey, threads, busy: false, failed: false, storageFailed: false, limited: hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage), imported: 0 })
        } catch {
          // Unreadable storage stays hidden; the notes page still opens normally.
          setState({ key: scopeKey, threads: [], busy: false, failed: false, storageFailed: false, limited: false, imported: 0 })
        }
      }
    }, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // The storage key is the identity; the scope object is rebuilt each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  // Another tab completing an import writes the mapping. Re-read the same
  // scoped keys so this banner stops offering threads another tab already
  // imported, and ask the parent to refresh the server-backed rail when this
  // passive tab gained at least one new mapping.
  useEffect(() => {
    const importsKey = conversationImportsKey(scope)
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== importsKey) return
      if (!mounted.current) return
      try {
        const { threads, imports } = readUnimportedConversationThreads(window.localStorage, scope, window.sessionStorage)
        const added = Object.keys(imports).some((threadId) => !importsRef.current[threadId])
        importsRef.current = imports
        setState((previous) => ({
          key: scopeKey,
          threads,
          busy: previous.key === scopeKey ? previous.busy : false,
          failed: previous.key === scopeKey ? previous.failed : false,
          storageFailed: previous.key === scopeKey ? previous.storageFailed : false,
          limited: hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage),
          imported: threads.length === 0 ? Object.keys(imports).length : previous.key === scopeKey ? previous.imported : 0,
        }))
        if (added) externalImportRef.current?.()
      } catch {
        // Storage stayed unreadable; the next visit re-reads it.
      }
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey])

  const stillCurrent = () => mounted.current && scopeAtRender.current === scopeKey

  function finish(next: Partial<typeof state>) {
    if (!stillCurrent()) return
    setState((previous) => ({
      key: scopeKey,
      threads: previous.key === scopeKey ? previous.threads : null,
      busy: previous.key === scopeKey ? previous.busy : false,
      failed: previous.key === scopeKey ? previous.failed : false,
      storageFailed: previous.key === scopeKey ? previous.storageFailed : false,
      limited: previous.key === scopeKey ? previous.limited : false,
      imported: previous.key === scopeKey ? previous.imported : 0,
      ...next,
    }))
  }

  if (!canImport) return null
  if (current.threads === null || current.threads.length === 0) {
    const status = current.imported > 0 ? <p className="studio-legacy-note" role="status">{legacyNotesText(copy, "imported", current.imported)}</p> : null
    if (!current.limited) return status
    return <div className="studio-legacy-banner">
      {status}
      <div><p role="alert">{copy.banner.limitedStorage}</p><Button type="button" size="sm" variant="outline" onClick={retryPermanent}>{copy.banner.retrySave}</Button></div>
    </div>
  }

  function retryPermanent() {
    const saved = persistSessionConversationImports(window.localStorage, scope, window.sessionStorage)
    if (!stillCurrent() || saved?.persistence !== "local") return
    finish({ limited: false, imported: Object.keys(saved.imports).length })
  }

  async function importAll() {
    if (current.busy || !current.threads?.length) return
    finish({ busy: true, failed: false, storageFailed: false, limited: false })
    try {
      // Re-read immediately before sending: the local thread ids are the
      // server's idempotency key, so this only avoids asking the server about
      // an obviously-already-imported thread; correctness does not depend on
      // this tab winning any race.
      const { threads: pending } = readUnimportedConversationThreads(window.localStorage, scope, window.sessionStorage)
      if (!pending.length) {
        const imports = readConversationImports(window.localStorage, scope, window.sessionStorage)
        finish({ threads: [], busy: false, failed: false, storageFailed: false, limited: hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage), imported: Object.keys(imports).length })
        return
      }
      const result = await importStudioConversationsBulk(workspaceId, {
        ...(scope.locationId !== "all" ? { locationId: scope.locationId } : {}),
        threads: pending.map((thread) => ({
          title: thread.title,
          notes: thread.notes,
          localThreadId: thread.id,
          ...(thread.documentVersionIds?.length ? { documentVersionIds: thread.documentVersionIds } : {}),
        })),
      })
      if (!stillCurrent()) return
      if (!result.ok) {
        finish({ busy: false, failed: true, storageFailed: false, limited: false })
        return
      }
      if (result.data.conversations.length !== pending.length) {
        finish({ busy: false, failed: true, storageFailed: false, limited: false })
        return
      }
      const entries = result.data.conversations.map((conversation, index) => {
        const thread = pending[index]
        return thread ? [thread.id, conversation.id] as const : null
      }).filter((entry): entry is readonly [string, string] => entry !== null)
      const saved = saveConversationImports(window.localStorage, scope, Object.fromEntries(entries), window.sessionStorage)
      // The server import is real and idempotent even if this browser cannot
      // persist the thread ids; sessionStorage keeps the mapping for this tab
      // when localStorage refuses the write.
      onImported(result.data.conversations)
      if (!saved) {
        finish({ busy: false, failed: false, storageFailed: true, limited: false })
        return
      }
      finish({ threads: [], busy: false, failed: false, storageFailed: false, limited: saved.persistence === "session", imported: result.data.conversations.length })
    } catch {
      finish({ busy: false, failed: true, storageFailed: false, limited: false })
    }
  }

  const notesHref = `/${locale}/owner/${workspaceSlug}/conversation/notes?location=${encodeURIComponent(locationSlug)}`
  return (
    <section className="studio-legacy-banner" aria-label={copy.banner.review}>
      <div>
        <strong>{copy.banner.title}</strong>
        <p>{legacyNotesText(copy, "body", current.threads.length)}</p>
        {current.failed && <p role="alert">{copy.banner.failed}</p>}
        {current.storageFailed && <p role="alert">{copy.banner.mappingFailed}</p>}
      </div>
      <div className="studio-legacy-actions">
        <Button type="button" size="sm" onClick={() => void importAll()} disabled={current.busy}>
          {current.busy ? copy.banner.importing : copy.banner.import}
        </Button>
        <Link className="studio-legacy-review" href={notesHref}>{copy.banner.review}</Link>
      </div>
    </section>
  )
}
