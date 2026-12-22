"use client"

import { Archive, Check, MessagesSquare, Pencil, Plus, Search, X } from "lucide-react"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"

import { useStudioOverlay, useStudioRailModal } from "./use-studio-overlay"

import type { PrototypeLocale } from "@/lib/copy"
import { listStudioConversations } from "@/lib/studio/client"
import { studioText } from "@/lib/studio/copy"
import type { StudioConversation } from "@/lib/studio/types"
import { STUDIO_TITLE_MAX } from "@/lib/studio/types"

import { studioConversationLabel, studioErrorText } from "./studio-errors"

const DAY_MS = 86_400_000

/** The rail's debounce before it asks the server for older title matches. */
export const STUDIO_RAIL_SEARCH_DEBOUNCE_MS = 250

/** The fallback when a workspace has no usable IANA timezone (seeded/test fixtures). */
export const STUDIO_RAIL_DEFAULT_TIME_ZONE = "Asia/Hong_Kong"

/**
 * The rail groups by the workspace's own calendar day, not the browser's and
 * not a guess from the UI language: the owner surfaces already render dates in
 * `workspace.timezone`. An absent or unusable zone falls back to Hong Kong so a
 * bad field can never make the server and the browser disagree.
 */
export function studioRailTimeZone(timezone?: string | null): string {
  const candidate = typeof timezone === "string" ? timezone.trim() : ""
  if (!candidate) return STUDIO_RAIL_DEFAULT_TIME_ZONE
  try {
    new Intl.DateTimeFormat("en", { timeZone: candidate }).format(0)
    return candidate
  } catch {
    return STUDIO_RAIL_DEFAULT_TIME_ZONE
  }
}

/** Formatters are cached per locale/zone: the grouping loop must not build one per row. */
const dayKeyFormatters = new Map<string, Intl.DateTimeFormat>()
const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>()
const headerFormatters = new Map<string, Intl.DateTimeFormat>()

function dayKeyFormatter(timeZone: string): Intl.DateTimeFormat {
  const cached = dayKeyFormatters.get(timeZone)
  if (cached) return cached
  const created = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
  dayKeyFormatters.set(timeZone, created)
  return created
}

function relativeFormatter(locale: PrototypeLocale): Intl.RelativeTimeFormat {
  const cached = relativeFormatters.get(locale)
  if (cached) return cached
  const created = new Intl.RelativeTimeFormat(locale, { numeric: "auto" })
  relativeFormatters.set(locale, created)
  return created
}

function headerFormatter(locale: PrototypeLocale): Intl.DateTimeFormat {
  const cached = headerFormatters.get(locale)
  if (cached) return cached
  const created = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
  headerFormatters.set(locale, created)
  return created
}

/** The market-local calendar day (`YYYY-MM-DD`) of an ISO timestamp, or null when invalid. */
export function studioRailDayKey(iso: string, timeZone: string): string | null {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return null
  try {
    const parts = dayKeyFormatter(timeZone).formatToParts(date)
    const value = (type: Intl.DateTimeFormatPartTypes): string | undefined => parts.find((part) => part.type === type)?.value
    const year = value("year")
    const month = value("month")
    const day = value("day")
    return year && month && day ? `${year}-${month}-${day}` : null
  } catch {
    return null
  }
}

function utcDay(key: string): number | null {
  const [year, month, day] = key.split("-").map(Number)
  if (!year || !month || !day) return null
  return Date.UTC(year, month - 1, day)
}

/**
 * `today` / `yesterday` (relative to the market's day) or the market-local
 * `YYYY-MM-DD` day for older rows. ISO-day keys are stable between the server
 * and the browser, so only the displayed label needs localisation.
 */
function recencyBucket(iso: string, now: Date, timeZone: string): string {
  const key = studioRailDayKey(iso, timeZone)
  if (!key) return ""
  const today = studioRailDayKey(now.toISOString(), timeZone)
  if (!today) return key
  const todayUtc = utcDay(today)
  const keyUtc = utcDay(key)
  if (todayUtc === null || keyUtc === null) return key
  const diff = Math.round((todayUtc - keyUtc) / DAY_MS)
  if (diff <= 0) return "today"
  if (diff === 1) return "yesterday"
  return key
}

/**
 * Recency headers are derived with Intl rather than hard-coded words, so the
 * three served locales get "Today" / "今日" / "今天" without a copy key. The
 * date fallback is the market-local ISO day; it is stable between server and
 * browser.
 */
function bucketLabel(bucket: string, locale: PrototypeLocale, fallback: string): string {
  try {
    if (bucket === "today" || bucket === "yesterday") {
      return relativeFormatter(locale).format(bucket === "today" ? 0 : -1, "day")
    }
    // For older rows the bucket is already the market-local day. Rebuild that
    // exact day as UTC midnight before formatting so no browser zone can shift
    // it across a date boundary; the explicit UTC zone keeps it deterministic.
    const keyUtc = utcDay(bucket)
    if (keyUtc === null) return fallback
    return headerFormatter(locale).format(new Date(keyUtc))
  } catch {
    return fallback
  }
}

export type StudioRailGroup = { bucket: string; label: string; items: StudioConversation[] }

/**
 * Sort newest-first and split into market-local recency groups. When
 * `filterLocally` is false the list is already the server's search result, so
 * the title is not re-filtered with a browser-only case fold.
 */
export function groupStudioConversations(
  conversations: StudioConversation[],
  options: { locale: PrototypeLocale; now: Date; timezone?: string | null; query?: string; untitledLabel: string; filterLocally?: boolean },
): StudioRailGroup[] {
  const timeZone = studioRailTimeZone(options.timezone)
  const needle = (options.query ?? "").trim().toLocaleLowerCase(options.locale)
  const filtered = (options.filterLocally === false || !needle
    ? conversations.slice()
    : conversations.filter((conversation) => (conversation.title.trim().length > 0 ? conversation.title : options.untitledLabel).toLocaleLowerCase(options.locale).includes(needle))
  ).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt) || b.id.localeCompare(a.id))
  const groups: StudioRailGroup[] = []
  for (const conversation of filtered) {
    const bucket = recencyBucket(conversation.lastMessageAt, options.now, timeZone)
    const last = groups[groups.length - 1]
    if (last && last.bucket === bucket) last.items.push(conversation)
    else groups.push({ bucket, label: bucketLabel(bucket, options.locale, options.untitledLabel), items: [conversation] })
  }
  return groups
}

/**
 * Persistent conversation list (design §3 "Conversation rail"): recency
 * grouping, search, new conversation, rename and archive. Every row belongs to
 * the signed-in member; selecting one loads it through the API rather than
 * trusting the client-side list. On narrow screens the same element is the
 * full-height drawer opened from the header.
 */
export function StudioConversationRail({
  locale,
  conversations,
  activeId,
  disabled,
  open,
  workspaceId,
  locationId,
  timezone,
  listNotice,
  onClose,
  onSelect,
  onNew,
  onArchive,
  onRename,
}: {
  locale: PrototypeLocale
  conversations: StudioConversation[]
  activeId: string | null
  disabled: boolean
  open: boolean
  /** When provided, a non-blank query searches the caller's full history server-side. */
  workspaceId?: string
  /** The rail list's current location scope; null/undefined means all locations. */
  locationId?: string | null
  /** The workspace's IANA timezone for the recency-group calendar days. */
  timezone?: string | null
  /** A StudioView-owned loading/error/true-empty region for the branch list. */
  listNotice?: ReactNode
  onClose: () => void
  onSelect: (id: string) => void
  onNew: () => void
  /** May return `false` (or reject) when the server refused the archive. */
  onArchive: (id: string) => boolean | void | Promise<boolean | void>
  /**
   * Returns the persisted conversation on success (the server normalises the
   * title, so the typed value is not authoritative), or null when refused.
   */
  onRename: (id: string, title: string) => Promise<StudioConversation | null>
}) {
  const t = studioText(locale)
  const [query, setQuery] = useState("")
  const [searchResults, setSearchResults] = useState<{ query: string; conversations: StudioConversation[] } | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [renameBusy, setRenameBusy] = useState(false)
  const [renameError, setRenameError] = useState(false)
  const closeButton = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const searchOperation = useRef(0)
  const searchAbort = useRef<AbortController | null>(null)

  const railRef = useRef<HTMLElement>(null)
  const narrow = useStudioRailModal()
  const modal = narrow && open
  const releaseFocus = useStudioOverlay({ active: modal, rootRef: railRef, initialFocusRef: closeButton, onClose })
  const rows = useRef(new Map<string, HTMLButtonElement>())
  const pendingRowFocus = useRef<string | null>(null)
  const renameOperation = useRef(0)
  useLayoutEffect(() => {
    if (editing || !pendingRowFocus.current) return
    rows.current.get(pendingRowFocus.current)?.focus()
    pendingRowFocus.current = null
  }, [editing])

  const trimmedQuery = query.trim()
  const remoteSearch = trimmedQuery.length > 0 && Boolean(workspaceId)

  // A search starts only after a short pause, replaces any in-flight read, and
  // ignores a late answer from an earlier query. Without a workspace id the rail
  // stays a local title filter (the pre-search behaviour, used by focused tests).
  useEffect(() => {
    if (!remoteSearch || !workspaceId) {
      // No setState here: the render already ignores stale search state while
      // no query is active, and clearing synchronously in an effect would add a
      // second render on every keystroke that empties the box.
      searchOperation.current += 1
      searchAbort.current?.abort()
      return
    }
    const operation = ++searchOperation.current
    const controller = new AbortController()
    searchAbort.current?.abort()
    searchAbort.current = controller
    const timer = setTimeout(() => {
      if (operation !== searchOperation.current || controller.signal.aborted) return
      setSearching(true)
      setSearchError(null)
      void listStudioConversations(workspaceId, locationId ?? null, trimmedQuery, controller.signal).then((result) => {
        if (operation !== searchOperation.current || controller.signal.aborted) return
        setSearching(false)
        if (result.ok) {
          setSearchResults({ query: trimmedQuery, conversations: result.data })
        } else if (result.code !== "aborted") {
          setSearchResults(null)
          setSearchError(trimmedQuery)
        }
      })
    }, STUDIO_RAIL_SEARCH_DEBOUNCE_MS)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [remoteSearch, workspaceId, locationId, trimmedQuery])

  function finishRename(id: string) {
    renameOperation.current += 1
    pendingRowFocus.current = id
    setRenameBusy(false)
    setEditing(null)
  }

  const groups = useMemo(() => {
    // A result envelope only applies to the query it was fetched for; a stale
    // response from an earlier query is ignored instead of rendering late.
    const matches = remoteSearch && searchResults?.query === trimmedQuery ? searchResults.conversations : []
    return groupStudioConversations(
      remoteSearch ? matches : conversations,
      {
        locale,
        now: new Date(),
        timezone,
        query: remoteSearch ? "" : trimmedQuery,
        untitledLabel: t.rail.untitled,
        filterLocally: !remoteSearch,
      },
    )
  }, [conversations, searchResults, remoteSearch, trimmedQuery, locale, timezone, t])

  const resultCount = groups.reduce((count, group) => count + group.items.length, 0)
  const searchActive = trimmedQuery.length > 0
  const searchErrorActive = remoteSearch && searchError === trimmedQuery
  const searchInFlight = remoteSearch && !searchErrorActive && (searching || searchResults?.query !== trimmedQuery)

  async function archiveSearchResult(id: string) {
    try {
      const accepted = await onArchive(id)
      if (accepted === false) return
    } catch {
      return
    }
    // Only a successful archive drops the row from the active server search.
    setSearchResults((current) => current && current.query === trimmedQuery
      ? { ...current, conversations: current.conversations.filter((entry) => entry.id !== id) }
      : current)
  }

  async function submitRename() {
    if (!editing) return
    const title = editing.value.trim()
    if (renameBusy) return
    if (title.length === 0) {
      finishRename(editing.id)
      return
    }
    const operation = ++renameOperation.current
    setRenameBusy(true)
    setRenameError(false)
    const id = editing.id
    const renamed = await onRename(id, title)
    if (operation !== renameOperation.current) return
    setRenameBusy(false)
    if (renamed) {
      // The persisted row wins: the repository collapses whitespace, so the typed
      // value may not be what was saved. Keep an active server search honest by
      // matching the persisted title against the query, dropping the row when it
      // no longer matches exactly as a fresh server search would.
      setSearchResults((current) => {
        if (!current || current.query !== trimmedQuery) return current
        const needle = current.query.toLocaleLowerCase(locale)
        const updated = current.conversations.map((conversation) => (conversation.id === id ? { ...conversation, ...renamed } : conversation))
        return {
          ...current,
          conversations: updated.filter((conversation) => (conversation.title.trim().length > 0 ? conversation.title : t.rail.untitled).toLocaleLowerCase(locale).includes(needle)),
        }
      })
      finishRename(id)
    } else setRenameError(true)
  }

  return (
    <aside ref={railRef} tabIndex={-1} inert={narrow && !open} role={modal ? "dialog" : undefined} aria-modal={modal ? true : undefined} className="studio-rail" data-open={open ? "true" : "false"} aria-label={t.rail.listLabel}>
      <header className="studio-rail-head">
        <h2>{t.rail.title}</h2>
        <div className="studio-rail-head-actions">
          <button type="button" className="studio-icon-button" onClick={() => { releaseFocus(); onNew() }} disabled={disabled} aria-label={t.rail.newChat} title={t.rail.newChat}>
            <Plus aria-hidden="true" />
          </button>
          <button ref={closeButton} type="button" className="studio-icon-button studio-drawer-close" onClick={onClose} aria-label={t.rail.close}>
            <X aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="studio-rail-search" role="search">
        <Search aria-hidden="true" />
        <label className="sr-only" htmlFor="studio-rail-search">{t.rail.search}</label>
        <input
          id="studio-rail-search"
          ref={search}
          type="search"
          value={query}
          maxLength={STUDIO_TITLE_MAX}
          placeholder={t.rail.search}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && query.length > 0) {
              event.preventDefault()
              setQuery("")
              search.current?.focus()
            }
          }}
          aria-controls="studio-rail-list"
          aria-describedby={searchActive ? "studio-rail-search-status" : undefined}
          autoComplete="off"
        />
      </div>
      {searchActive && (
        <p id="studio-rail-search-status" className="sr-only" role="status" aria-live="polite">
          {searchInFlight ? t.status.reading : searchErrorActive ? "" : `${t.rail.search}: ${resultCount}`}
        </p>
      )}
      {searchErrorActive && <p className="studio-rail-error" role="alert">{studioErrorText(t, "unavailable")}</p>}
      {!trimmedQuery && listNotice && <div className="studio-rail-notice">{listNotice}</div>}
      {groups.length === 0 ? (
        !searchErrorActive && !searchInFlight && (searchActive || !listNotice) && (
          <div className="studio-rail-empty" id="studio-rail-list">
            <MessagesSquare aria-hidden="true" />
            {searchActive ? <p>{t.rail.noMatches}</p> : <p><strong>{t.rail.emptyTitle}</strong><span>{t.rail.emptyBody}</span></p>}
          </div>
        )
      ) : (
        <nav id="studio-rail-list" className="studio-rail-list" aria-label={t.rail.listLabel} aria-busy={searchInFlight ? true : undefined}>
          {groups.map((group) => (
            <section key={group.bucket} className="studio-rail-group">
              <h3 suppressHydrationWarning>{group.label}</h3>
              <ul>
                {group.items.map((conversation) => {
                  const active = conversation.id === activeId
                  const title = studioConversationLabel(t, conversation.title)
                  const canEdit = conversation.accessRole === "owner" && conversation.status === "active"
                  if (canEdit && editing?.id === conversation.id) {
                    return (
                      <li key={conversation.id} className="studio-rail-item is-editing">
                        <form
                          className="studio-rail-rename"
                          onSubmit={(event) => {
                            event.preventDefault()
                            void submitRename()
                          }}
                          onKeyDown={(event) => {
                            if (event.key === "Escape") {
                              event.preventDefault()
                              event.stopPropagation()
                              finishRename(conversation.id)
                            }
                          }}
                        >
                          <label className="sr-only" htmlFor={`studio-rename-${conversation.id}`}>{t.rail.rename}</label>
                          <input
                            id={`studio-rename-${conversation.id}`}
                            autoFocus
                            value={editing.value}
                            maxLength={STUDIO_TITLE_MAX}
                            onChange={(event) => setEditing({ id: conversation.id, value: event.target.value })}
                          />
                          <button type="submit" className="studio-icon-button" aria-label={t.rail.rename} disabled={renameBusy}>
                            <Check aria-hidden="true" />
                          </button>
                          <button type="button" className="studio-icon-button" aria-label={t.rail.close} onClick={() => finishRename(conversation.id)}>
                            <X aria-hidden="true" />
                          </button>
                        </form>
                      </li>
                    )
                  }
                  return (
                    <li key={conversation.id} className="studio-rail-item" data-active={active ? "true" : undefined} data-archived={conversation.status === "archived" ? "true" : undefined}>
                      <button
                        type="button"
                        className="studio-rail-select"
                        ref={(element) => { if (element) rows.current.set(conversation.id, element); else rows.current.delete(conversation.id) }}
                        onClick={() => { releaseFocus(); onSelect(conversation.id) }}
                        disabled={disabled}
                        aria-current={active ? "page" : undefined}
                        title={title}
                      >
                        <MessagesSquare aria-hidden="true" />
                        <span>{title}</span>
                      </button>
                      {canEdit && <span className="studio-rail-item-actions">
                        <button
                          type="button"
                          className="studio-icon-button"
                          disabled={disabled}
                          aria-label={`${t.rail.rename}: ${title}`}
                          title={t.rail.rename}
                          onClick={() => {
                            setRenameError(false)
                            setEditing({ id: conversation.id, value: conversation.title })
                          }}
                        >
                          <Pencil aria-hidden="true" />
                        </button>
                        {conversation.status !== "archived" && (
                          <button
                            type="button"
                            className="studio-icon-button"
                            disabled={disabled}
                            aria-label={`${t.rail.archive}: ${title}`}
                            title={t.rail.archive}
                            onClick={() => {
                              // Archive from a search result that is not on the
                              // newest page: wait for the server result, then drop
                              // it from the visible matches on success only.
                              void archiveSearchResult(conversation.id)
                            }}
                          >
                            <Archive aria-hidden="true" />
                          </button>
                        )}
                      </span>}
                    </li>
                  )
                })}
              </ul>
            </section>
          ))}
        </nav>
      )}
      {renameError && <p className="studio-rail-error" role="alert">{studioErrorText(t, "unavailable")}</p>}
    </aside>
  )
}
