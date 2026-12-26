import Link from "next/link"
import { Camera, Globe2, History, MapPin, TriangleAlert } from "lucide-react"

import { Button } from "@/components/ui/button"
import { CapabilityBadge, PageIntro, ProviderBadge, SectionCard } from "@/components/product-ui"
import { GoogleDisconnectButton, InstagramDisconnectButton, InstagramHandleForm, type InstagramBranch } from "@/components/workspace/integrations-client"
import { copy, type PrototypeLocale } from "@/lib/copy"
import { branchInstagramCopy } from "@/lib/copy-branch-instagram"
import type { Capability } from "@/lib/domain"
import { limitationLabel } from "@/lib/funnel/report-labels"
import { formatDateTime } from "@/lib/workspace/format"
import type { IntegrationsModel } from "@/lib/workspace/queries-pages"
import { fill } from "@/lib/copy-ui"

/**
 * Evidence reads, draft generation and external publishing are separate
 * capabilities; every card shows the real scope and recovery path. The Google
 * connect link starts the OAuth flow for this workspace (Phase 2 route); an
 * expired, revoked or errored connection carries a "requires re-authorisation"
 * note. The Instagram card confirms the public handle inline (Phase 6) and, once
 * the flag is on, connects a professional account (P20.1) for the future
 * explicit publishing and insight features. Nothing on this page publishes.
 */
export function IntegrationsView({ locale, workspaceSlug, workspaceId, timezone, branch, model, googleConfigured = true, instagramConfigured = false, instagramOutcome = null }: { locale: PrototypeLocale; workspaceSlug: string; workspaceId: string; timezone: string; branch: InstagramBranch; model: IntegrationsModel; googleConfigured?: boolean; instagramConfigured?: boolean; instagramOutcome?: string | null }) {
  const pc = copy[locale].workspaceBusiness.integrations
  const base = `/${locale}/owner/${workspaceSlug}`
  const googleOk = model.google.status === "active"
  const googleNeedsReauth = model.google.status === "expired" || model.google.status === "revoked" || model.google.status === "error"
  // "evidence reads from Google stop until the owner reconnects" was false: the
  // scan engine never reads oauth_connections. GBP evidence comes from Google
  // Places New and SerpApi, keyed by GOOGLE_PLACES_KEY / SERPAPI_API_KEY, so
  // nothing about collection changes when this connection lapses. Now that a
  // Disconnect button sits beside it, an owner would have acted on that.
  const reauthNote = pc.reauthNote
  const googleUnavailableNote = pc.googleUnavailableNote
  const googleConnectLabel = googleOk || googleNeedsReauth ? pc.reAuthorise : pc.connectGoogle
  const googleCapability: Capability = googleOk ? "Live" : "Requires connection"
  const googleStatus = pc.googleStatus[model.google.status]
  const igState = model.instagram.state === "unknown" ? "unavailable" : model.instagram.state
  const webState = model.website.state === "unknown" ? "unavailable" : model.website.state
  // P20.1: the Meta Graph connection is separate from the public handle above.
  const instagramConnection = model.instagram.connection
  const instagramConnected = instagramConnection.status === "active" && instagramConnection.accountRef !== null
  const instagramNeedsReauth = instagramConnection.status === "expired" || instagramConnection.status === "revoked" || instagramConnection.status === "error"
  const instagramAccount = instagramConnection.accountRef?.username ?? null
  const input = branch.selected?.instagram
  const instagramStatus = instagramConnected && instagramAccount ? fill(pc.instagramConnectedAs, { account: instagramAccount })
    : input?.handle ? `@${input.handle}` : input?.state === "cleared" ? branchInstagramCopy[locale].cleared
    : input?.state === "never_supplied" ? pc.noHandleProvided : null
  const instagramConnectLabel = instagramConnected || instagramNeedsReauth ? pc.instagramReconnect : pc.instagramConnectAccount
  // The callback's outcome code is content-free; only these two friendly
  // messages exist, and anything else is the generic failure. No provider text.
  const instagramOutcomeNote = instagramOutcome === "ok" ? null : instagramOutcome === "declined" ? pc.instagramConnectCancelled : instagramOutcome ? pc.instagramConnectFailed : null
  const cards = [
    {
      key: "google",
      icon: MapPin,
      name: pc.googleBusinessProfile,
      status: googleStatus,
      capability: googleCapability,
      lastSync: model.google.updatedAt ? formatDateTime(model.google.updatedAt, locale, timezone) : "—",
      scope: pc.readProfileAndReviews,
      // Disconnect is offered only while a connection is actually active:
      // there is nothing to withdraw from an expired or revoked one, and the
      // route would answer `disconnected: false` anyway.
      // Without OAuth configuration the start route answers 503 JSON, so the
      // link would strand the owner on a raw error body; say so here instead.
      action: <>{googleNeedsReauth && googleConfigured && <p className="limitation-note" role="status"><TriangleAlert /> {reauthNote}</p>}{!googleConfigured && <p className="limitation-note" role="status"><TriangleAlert /> {googleUnavailableNote}</p>}{googleConfigured ? <Button asChild variant={googleOk ? "outline" : "default"}><a href={`/api/oauth/google/start?workspace=${encodeURIComponent(workspaceSlug)}&locale=${locale}`}>{googleConnectLabel}</a></Button> : <Button variant="outline" disabled>{googleConnectLabel}</Button>}{googleOk && <GoogleDisconnectButton locale={locale} workspaceId={workspaceId} />}</>,
      badge: null,
    },
    {
      key: "instagram",
      icon: Camera,
      name: pc.instagramPublicEvidence,
      status: instagramStatus,
      capability: "Beta" as Capability,
      lastSync: instagramConnection.updatedAt ? formatDateTime(instagramConnection.updatedAt, locale, timezone) : model.website.observedAt ? formatDateTime(model.website.observedAt, locale, timezone) : "—",
      scope: pc.publicEvidenceNoPublishing,
      // The account connection, the public handle confirmation and the scan
      // limitation all sit on this one card because they are one integration
      // surface; each note names which of the three it is about.
      action: <>{instagramOutcomeNote && <p className="limitation-note" role="status"><TriangleAlert /> {instagramOutcomeNote}</p>}{instagramConnected && <p className="limitation-note">{pc.instagramConnectionScope}</p>}{instagramNeedsReauth && instagramConfigured && <p className="limitation-note" role="status"><TriangleAlert /> {reauthNote}</p>}{!instagramConfigured && <p className="limitation-note" role="status"><TriangleAlert /> {pc.instagramUnavailableNote}</p>}{model.instagram.state !== "measured" && model.instagram.limitationCode && <p className="limitation-note" role="status"><TriangleAlert /> {limitationLabel(locale, model.instagram.limitationCode)}</p>}{instagramConfigured ? <Button asChild variant={instagramConnected ? "outline" : "default"}><a href={`/api/oauth/instagram/start?workspace=${encodeURIComponent(workspaceSlug)}&locale=${locale}`}>{instagramConnectLabel}</a></Button> : <Button variant="outline" disabled>{instagramConnectLabel}</Button>}{instagramConnected && <InstagramDisconnectButton locale={locale} workspaceId={workspaceId} />}
        <InstagramHandleForm key={`${workspaceId}:${branch.selected?.id}:${input?.revision}:${input?.state}`} locale={locale} workspaceId={workspaceId} branch={branch} />
      </>,
      badge: <ProviderBadge state={igState} locale={locale} />,
    },
    {
      key: "website",
      icon: Globe2,
      name: pc.publicWebsite,
      status: model.website.checksEvaluated ? (fill(pc.ofChecksPassed, { checksPassed: String(model.website.checksPassed), checksEvaluated: model.website.checksEvaluated })) : pc.notEvaluated,
      capability: "Live" as Capability,
      lastSync: model.website.observedAt ? formatDateTime(model.website.observedAt, locale, timezone) : "—",
      scope: pc.publicPagesOnly,
      action: null,
      badge: <ProviderBadge state={webState} locale={locale} />,
    },
  ]
  return (
    <div className="settings-page integrations-page">
      <PageIntro eyebrow={pc.connectionScopeAndProvider} title={pc.integrations} description={pc.evidenceReadsDraftGeneration} actions={<Button asChild variant="outline"><Link href={`${base}/settings/activity`}><History /> {pc.viewRecoveryLog}</Link></Button>} />
      <div className="integration-grid">
        {cards.map((card) => (
          <SectionCard key={card.key}>
            <div className="integration-head"><span data-source={card.key}><card.icon aria-hidden="true" /></span><div><h2>{card.name}</h2><p>{card.status}</p></div>{card.badge ?? <CapabilityBadge value={card.capability} />}</div>
            <dl className="integration-meta"><div><dt>{pc.lastSync}</dt><dd>{card.lastSync}</dd></div><div><dt>{pc.scope}</dt><dd>{card.scope}</dd></div></dl>
            {card.action && <div className="integration-actions">{card.action}</div>}
          </SectionCard>
        ))}
      </div>
    </div>
  )
}
