"use client"

import { ArrowUpRight, X } from "lucide-react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { Component, lazy, Suspense, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import type { ActionDetailViewProps } from "@/components/workspace/action-detail-view"
import { campaignReviewCopy } from "@/components/workspace/action-detail/campaign-copy"
import type { PrototypeLocale } from "@/lib/copy"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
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
  locationSlug: string
  conversationId: string
  requestId: string | null
  review: ActionDetailViewProps | null
}

export function CampaignReview({ locale, workspaceSlug, locationSlug, conversationId, requestId, review: authorized }: Props) {
  const router = useRouter()
  const revoke = useRevokeStudioReview()
  const [revoked, setRevoked] = useState(false)
  // The fallback link is outside the editor and needs the same exact target.
  const review = !revoked && requestId && authorized?.inScope && authorized.role !== "viewer" &&
    authorized.initialVersionId && authorized.detail.versions.some(version =>
      version.id === authorized.initialVersionId && version.action_id === authorized.detail.action.id)
    ? authorized : null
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
  const task = review?.initialVersionId && `${base}/actions/${review.detail.action.id}?${new URLSearchParams({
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
          <h2 id={title}>{review ? channel : studio.starter}</h2>
          {task && <Button asChild variant="ghost" size="sm">
            <Link href={task} prefetch={false}>{t.task}<ArrowUpRight aria-hidden="true" /></Link>
          </Button>}
          <Button ref={closeRef} variant="ghost" size="icon" aria-label={t.close} onClick={close}><X /></Button>
        </header>
        {review && requestId
          ? <ReviewEditorBoundary key={review.initialVersionId} locale={locale}>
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
          : <p className="p-4" role="alert">{t.unavailable}</p>}
      </section>
    </div>
  )
}
