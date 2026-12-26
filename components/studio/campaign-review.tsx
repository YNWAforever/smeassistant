"use client"

import { ArrowUpRight, X } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Component, lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import type { ActionDetailViewProps } from "@/components/workspace/action-detail-view"
import { campaignReviewCopy } from "@/components/workspace/action-detail/campaign-copy"
import type { PrototypeLocale } from "@/lib/copy"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
import { subscribeAuthSessionChange } from "@/lib/identity/session-events"
import { EXPECTED_ACTOR } from "@/lib/workspace/expected-actor"
import { useRevokeStudioReview } from "./draft-session"
import { useStudioOverlay } from "./use-studio-overlay"
import styles from "./campaign-review.module.css"

const ActionDetailPanel = lazy(async () => ({
  default: (await import("@/components/workspace/action-detail-panel")).ActionDetailPanel,
}))

const editorUnavailable = {
  en: "The editor couldn’t load. Open the task to review this version.",
  "zh-HK": "載入唔到編輯器。請開啟任務核對呢個版本。",
  "zh-TW": "無法載入編輯器。請開啟任務確認這個版本。",
}

function documentHidden(): boolean {
  return document.visibilityState === "hidden"
}

/** Keep navigation outside both the pending and failed editor trees. */
class ReviewEditorBoundary extends Component<{ locale: PrototypeLocale; children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    if (this.state.failed) return <p className="p-4" role="alert">{editorUnavailable[this.props.locale]}</p>
    return <Suspense fallback={null}>{this.props.children}</Suspense>
  }
}

type Props = {
  locale: PrototypeLocale
  workspaceSlug: string
  workspaceId: string
  userId: string
  locationSlug: string
  conversationId: string
  requestId: string | null
  review: ActionDetailViewProps | null
}

export function CampaignReview({
  locale, workspaceSlug, workspaceId, userId, locationSlug, conversationId, requestId, review: authorized,
}: Props) {
  const router = useRouter()
  const revoke = useRevokeStudioReview()
  const [revoked, setRevoked] = useState(false)
  // Server authorization can become stale before hydration or while another
  // tab switches accounts. Never paint the review until this tab verifies the
  // current session.
  const [concealed, setConcealed] = useState(true)
  // Stay unmounted until the first successful check. After that, blur only
  // hides the editor: unmounting would cancel an approved download or copy
  // that is still waiting for its receipt.
  const [revealed, setRevealed] = useState(false)
  const check = useRef<AbortController | null>(null)
  // The fallback link is outside the editor and needs the same exact target.
  const authorizedReview = requestId && authorized?.inScope && authorized.role !== "viewer" &&
    authorized.initialVersionId && authorized.detail.versions.some(version =>
      version.id === authorized.initialVersionId && version.action_id === authorized.detail.action.id)
    ? authorized : null
  const review = !revoked && revealed ? authorizedReview : null
  const rootRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement>(null)
  const dirty = useRef(false)
  const leaving = useRef(false)
  const title = useId()
  const t = campaignReviewCopy[locale]
  const studio = studioCampaignCopy[locale]
  const base = `/${locale}/owner/${workspaceSlug}`
  const scope = { location: locationSlug, chat: conversationId }
  const target = requestId ? `studio-campaign-${requestId}` : null
  const task = !concealed && review?.initialVersionId && `${base}/actions/${review.detail.action.id}?${new URLSearchParams({
    ...scope, from: "studio", version: review.initialVersionId,
  })}`
  function close() {
    if (dirty.current && !window.confirm(t.discard)) return
    leaving.current = true
    router.replace(`${base}/conversation?${new URLSearchParams(scope)}${target ? "#" + target : ""}`, { scroll: false })
  }
  useLayoutEffect(() => {
    returnFocusRef.current = target ? document.getElementById(target) : null
    const viewport = window.visualViewport
    const root = rootRef.current
    if (!viewport || !root) return
    // The mobile keyboard can shrink the visual viewport without changing dvh.
    const resize = () => {
      root.style.setProperty("--review-height", `${viewport.height}px`)
      root.style.setProperty("--review-top", `${viewport.offsetTop}px`)
    }
    resize()
    viewport.addEventListener("resize", resize)
    viewport.addEventListener("scroll", resize)
    return () => {
      viewport.removeEventListener("resize", resize)
      viewport.removeEventListener("scroll", resize)
    }
  }, [target])
  useStudioOverlay({ active: true, rootRef, initialFocusRef: closeRef, returnFocusRef, onClose: close })

  useEffect(() => {
    if (!authorizedReview || !requestId) return
    let active = true
    function conceal() {
      check.current?.abort()
      check.current = null
      if (active) setConcealed(true)
    }
    async function restore(force = false) {
      if (!active) return
      if (force) {
        check.current?.abort()
        check.current = null
      }
      if (documentHidden()) {
        setConcealed(true)
        return
      }
      // Focus and visibilitychange can arrive together on return. One
      // in-flight check is enough, while a real session change forces a
      // fresh request that cannot reuse the previous session's result.
      if (check.current) return
      const controller = new AbortController()
      check.current = controller
      setConcealed(true)
      try {
        const response = await fetch(
          `/api/studio/conversations?workspaceId=${encodeURIComponent(workspaceId)}`,
          {
            method: "HEAD", cache: "no-store", credentials: "same-origin",
            headers: { [EXPECTED_ACTOR]: userId }, signal: controller.signal,
          },
        )
        if (!active || controller.signal.aborted || documentHidden()) return
        if (response.status === 204) {
          setRevealed(true)
          setConcealed(false)
        }
        else if ([401, 403, 404].includes(response.status)) {
          setRevoked(true)
          revoke?.()
        }
      } catch {
        // An unavailable verification leaves the sensitive review concealed.
      } finally {
        if (check.current === controller) check.current = null
      }
    }
    function visibility() {
      if (documentHidden()) conceal()
      else void restore()
    }
    function resume() { void restore() }
    void restore()
    window.addEventListener("blur", conceal)
    window.addEventListener("focus", resume)
    window.addEventListener("pageshow", resume)
    document.addEventListener("visibilitychange", visibility)
    const stopSessionChanges = subscribeAuthSessionChange(() => { void restore(true) })
    return () => {
      active = false
      check.current?.abort()
      check.current = null
      stopSessionChanges()
      window.removeEventListener("blur", conceal)
      window.removeEventListener("focus", resume)
      window.removeEventListener("pageshow", resume)
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [authorizedReview, requestId, revoke, userId, workspaceId])

  useLayoutEffect(() => {
    // Same-workspace Back is outside the Studio draft provider's leave guard.
    // Preserve the router entry only. No draft text goes into history.
    const { href } = window.location
    const state = window.history.state
    const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } } }).navigation
    const index = navigation?.currentEntry?.index
    function traverse(event: PopStateEvent) {
      if (!dirty.current || window.location.href === href || window.confirm(t.discard)) return
      event.stopImmediatePropagation()
      const next = navigation?.currentEntry?.index
      if (index !== undefined && next !== undefined && index !== next) window.history.go(index - next)
      else window.history.pushState(state, "", href)
    }
    function unload(event: BeforeUnloadEvent) {
      if (!dirty.current) return
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("popstate", traverse, true)
    window.addEventListener("beforeunload", unload)
    return () => {
      window.removeEventListener("popstate", traverse, true)
      window.removeEventListener("beforeunload", unload)
    }
  }, [t.discard, review?.initialVersionId])

  const channel = review?.detail.action.templateKey === "offer-instagram-post" ? studio.instagram : studio.google
  return (
    <div ref={rootRef} className={styles.backdrop} role="dialog" aria-modal="true" aria-labelledby={title} tabIndex={-1}
      onClick={event => { if (event.target === event.currentTarget) close() }}
      onClickCapture={event => {
        if (dirty.current && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
          event.target instanceof Element && event.target.closest("a[href]") && !window.confirm(t.discard)) event.preventDefault()
      }}>
      <section className={styles.sheet}>
        <header className={styles.bar}>
          <h2 id={title}>{!concealed && review ? channel : studio.starter}</h2>
          {task && <Button asChild variant="ghost" size="sm">
            <Link href={task} prefetch={false}>{t.task}<ArrowUpRight aria-hidden="true" /></Link>
          </Button>}
          <Button ref={closeRef} variant="ghost" size="icon" aria-label={t.close} onClick={close}><X /></Button>
        </header>
        {review && requestId
          ? <>
            {concealed && <p className="p-4" role="status">{t.accessCheck}</p>}
            <div hidden={concealed} className={styles.body}>
              <ReviewEditorBoundary key={review.initialVersionId} locale={locale}>
                <ActionDetailPanel {...review} campaignReview reviewActions={{
                  onDirtyChange(value) { dirty.current = value },
                  onRevoked() {
                    if (revoke) revoke()
                    else setRevoked(true)
                  },
                  onSaved(version) {
                    if (!rootRef.current || leaving.current) return
                    // Re-read the exact new version through the page. Task 5 also
                    // refreshes the originating card on version and review changes.
                    const params = new URLSearchParams({ ...scope, review: requestId, version })
                    router.replace(`${base}/conversation?${params}`, { scroll: false })
                  },
                }} />
              </ReviewEditorBoundary>
            </div>
          </>
          : authorizedReview && concealed
            ? <p className="p-4" role="status">{t.accessCheck}</p>
            : <p className="p-4" role="alert">{t.unavailable}</p>}
      </section>
    </div>
  )
}
