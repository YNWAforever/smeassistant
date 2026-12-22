"use client"

import { StudioProse } from "@/components/studio/prose"
import { ArrowDown, Info, LoaderCircle, TriangleAlert } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import type { PrototypeLocale } from "@/lib/copy"
import { studioText } from "@/lib/studio/copy"
import type { StudioMessage, StudioStreamStage } from "@/lib/studio/types"

import { StudioMessageBubble } from "./message-bubble"

/**
 * How far from the bottom still counts as "at the bottom". A few pixels of
 * layout drift (a status line, a resized composer, font metrics) must not stop
 * the thread from following the reply the owner is waiting for.
 */
export const STUDIO_FOLLOW_TOLERANCE_PX = 48

export type StudioThreadError = {
  code: string
  message: string
  retryable: boolean
  retryLabel?: string
  /** A neutral notice (the owner stopped a reply) rather than a failure. */
  tone?: "notice"
}

/**
 * The continuous thread (design §3 "Thread", §8 "Accessibility").
 *
 * `role="log"` with `aria-live="polite"` announces each appended turn without
 * interrupting the owner. A stable stage announcer sits outside the busy log;
 * partial tokens stay visual until the final message enters the log. History
 * preserves the reading anchor; new content follows only at the bottom. Only
 * the thread scrolls, so the page and composer stay put.
 */
export function StudioMessageThread({
  locale,
  workspaceSlug,
  locationSlug,
  conversationId,
  messages,
  optimisticUser,
  pending,
  streaming,
  hasMore,
  loadingEarlier,
  onLoadEarlier,
  error,
  onRetry,
  onRetryMessage,
  retryDisabled,
  canSaveVersions,
  empty,
  brief,
  campaignTurn,
}: {
  locale: PrototypeLocale
  workspaceSlug: string
  locationSlug: string
  conversationId?: string | null
  messages: StudioMessage[]
  optimisticUser: StudioMessage | null
  pending: { stage: StudioStreamStage | null; text: string } | null
  streaming: boolean
  hasMore: boolean
  loadingEarlier: boolean
  onLoadEarlier: () => void
  error: StudioThreadError | null
  onRetry: () => void
  onRetryMessage?: (prompt: string, code: string) => void
  retryDisabled?: boolean
  canSaveVersions: boolean
  empty?: ReactNode
  brief?: ReactNode
  campaignTurn?: (message: StudioMessage) => { prompt: string; reply: ReactNode } | undefined
}) {
  const t = studioText(locale)
  const thread = useRef<HTMLDivElement>(null)
  const briefStart = useRef<HTMLDivElement>(null)
  const earlierHadFocus = useRef(false)
  const position = useRef<{
    conversation: string | null
    firstId: string | undefined
    anchor: HTMLElement | null
    offset: number
    atBottom: boolean
    height?: number
  } | null>(null)
  const conversation = conversationId ?? messages[0]?.conversationId ?? null
  const [showJump, setShowJump] = useState(false)

  function distanceFromBottom(node: HTMLElement) {
    return node.scrollHeight - node.clientHeight - node.scrollTop
  }

  function rememberPosition() {
    const node = thread.current
    if (!node) return
    const top = node.getBoundingClientRect().top + node.clientTop
    const anchor = Array.from(node.querySelectorAll<HTMLElement>(".studio-messages > li"))
      .find((row) => row.getBoundingClientRect().bottom > top) ?? null
    position.current = {
      height: position.current?.height,
      conversation,
      firstId: messages[0]?.id,
      anchor,
      offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
      // Tolerate layout drift, but not a whole message, when deciding to follow.
      atBottom: distanceFromBottom(node) <= STUDIO_FOLLOW_TOLERANCE_PX,
    }
    if (position.current.atBottom) setShowJump(false)
  }

  function jumpToLatest() {
    const node = thread.current
    if (!node) return
    node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight)
    rememberPosition()
    setShowJump(false)
  }

  // The previous committed layout (updated on reader scroll) is the before
  // snapshot. Measure the new layout before paint, including token-only updates.
  // Deliberately runs after every commit; showing the jump button settles in
  // one extra render because setting it to true again is a no-op.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    const node = thread.current
    if (!node) return
    const before = position.current
    const sameConversation = before?.conversation === conversation
    const prepended = sameConversation && before?.firstId !== undefined
      && messages.findIndex((message) => message.id === before.firstId) > 0
    const heightBefore = node.scrollHeight
    // Sending from history keeps the reading position (acceptance contract);
    // the jump button below is the way back to the new turn.
    if (briefStart.current && (!before || !sameConversation)) {
      // Open at the offer on a phone, without focusing a field or opening the keyboard.
      node.scrollTop = messages.length ? node.scrollTop + briefStart.current.getBoundingClientRect().top - node.getBoundingClientRect().top : 0
    } else if (!before || !sameConversation || (before.atBottom && !prepended)) {
      node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight)
    } else if (before.anchor && node.contains(before.anchor)) {
      const top = node.getBoundingClientRect().top + node.clientTop
      node.scrollTop += before.anchor.getBoundingClientRect().top - top - before.offset
    }
    if (!hasMore && earlierHadFocus.current) {
      // A removed/disabled button may leave focus on body. Do not take it back
      // if the owner already moved to the composer or another control.
      if (document.activeElement === document.body) node.focus({ preventScroll: true })
      earlierHadFocus.current = false
    }
    rememberPosition()
    // New content arrived below a reader who scrolled up: offer a way back.
    if (sameConversation && !prepended && position.current && !position.current.atBottom
      && (streaming || pending !== null || heightBefore > (before?.height ?? heightBefore))) {
      setShowJump(true)
    }
    if (position.current) position.current.height = node.scrollHeight
  })

  // The thread can change size without a render (the composer grows, the
  // window rotates). Stay pinned to the bottom when the reader was there.
  useEffect(() => {
    const node = thread.current
    if (!node || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => {
      if (position.current?.atBottom) node.scrollTop = Math.max(0, node.scrollHeight - node.clientHeight)
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  const stageLabel = pending?.stage ? t.status[pending.stage] : t.status.reading
  const showEmpty = messages.length === 0 && !optimisticUser && !pending && !streaming

  return (
    <div className="studio-thread-region">
      {/* A final message clears pending before the stream terminator arrives. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{pending ? stageLabel : ""}</div>
      <div ref={thread} onScroll={rememberPosition} tabIndex={-1} className="studio-thread" role="log" aria-live="polite" aria-relevant="additions" aria-label={t.header.title} aria-busy={streaming || undefined}>
        {hasMore && (
          <div className="studio-thread-earlier">
            <Button type="button" variant="outline" size="sm"
              onFocus={() => { earlierHadFocus.current = true }}
              onBlur={(event) => { if (event.relatedTarget) earlierHadFocus.current = false }}
              onClick={() => { rememberPosition(); onLoadEarlier() }} disabled={loadingEarlier}>
              {loadingEarlier ? <LoaderCircle className="studio-spin" aria-hidden="true" /> : null}
              {t.thread.loadEarlier}
            </Button>
          </div>
        )}
        {showEmpty && !brief && empty}
        <ol className="studio-messages" aria-label={t.rail.listLabel}>
          {messages.map((message, index) => {
            const previous = messages[index - 1]
            const onRetryWarning = message.role === "assistant" && previous?.role === "user" && onRetryMessage
              ? (code: string) => onRetryMessage(previous.content, code)
              : undefined
            return (
              <li key={message.id}>
                <StudioMessageBubble
                  locale={locale}
                  workspaceSlug={workspaceSlug}
                  locationSlug={locationSlug}
                  conversationId={conversationId}
                  message={message}
                  campaign={campaignTurn?.(message)}
                  canSaveVersions={canSaveVersions}
                  onRetryWarning={onRetryWarning}
                />
              </li>
            )
          })}
          {optimisticUser && (
            <li>
              <StudioMessageBubble
                locale={locale}
                workspaceSlug={workspaceSlug}
                locationSlug={locationSlug}
                conversationId={conversationId}
                message={optimisticUser}
                canSaveVersions={canSaveVersions}
                pending
              />
            </li>
          )}
          {pending && (
            <li>
              <div className="studio-message studio-message-assistant studio-pending" aria-hidden="true">
                <header className="studio-message-head">
                  <span className="studio-message-role">{t.message.assistant}</span>
                </header>
                <div className="studio-message-parts">
                  {pending.text.length > 0 ? (
                    <StudioProse text={pending.text} className="studio-streaming-text" />
                  ) : null}
                  <p className="studio-status">
                    <span className="studio-typing" aria-hidden="true"><span /><span /><span /></span>
                    <span>{stageLabel}</span>
                  </p>
                </div>
              </div>
            </li>
          )}
        </ol>
        {brief && <div ref={briefStart}>{brief}</div>}
        <div className="studio-thread-end" aria-hidden="true" />
      </div>
      {showJump && (
        <div className="studio-jump">
          <Button type="button" size="sm" variant="outline" onClick={jumpToLatest}>
            <ArrowDown aria-hidden="true" />
            {t.thread.jumpToLatest}
          </Button>
        </div>
      )}
      {error && (
        <div className={error.tone === "notice" ? "studio-error-banner studio-notice-banner" : "studio-error-banner"} role={error.tone === "notice" ? "status" : "alert"}>
          {error.tone === "notice" ? <Info aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
          <div>
            <p>{error.message}</p>
            {error.retryable && (
              <Button type="button" size="sm" variant="outline" disabled={retryDisabled} onClick={onRetry}>{error.retryLabel ?? t.message.retry}</Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
