"use client"

import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

import { EmptyState } from "@/components/kinnso/states"
import { PageIntro, SectionCard } from "@/components/product-ui"
import { RoleNotice } from "@/components/states/role-notice"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AssetRightsControls, AssetUploadDialog } from "@/components/workspace/assets-client"
import {AssetPreview} from './asset-preview'
import { LocationSelect } from "@/components/workspace/location-select"
import { copy, type PrototypeLocale } from "@/lib/copy"
import type { AssetItem } from "@/lib/workspace/assets"
import type { WorkspaceRole } from "@/lib/workspace/authorize-workspace"
import { formatDateTime, withLocation } from "@/lib/workspace/format"
import { Button } from "@/components/ui/button"

export interface AssetsViewProps {
  locale: PrototypeLocale
  workspaceId: string
  workspaceSlug: string
  timezone: string
  role: WorkspaceRole
  location: string
  locations: Array<{ id: string; slug: string; name: string; canUpload: boolean }>
  /** Rows with 60 s signed URLs and a per-row scope decision from the page (§3.9). */
  assets: Array<AssetItem & { inScope: boolean }>
  canUpload: boolean
  canUploadWorkspaceWide: boolean
}

function subscribeToFragment(onChange: () => void) {
  window.addEventListener("hashchange", onChange)
  window.addEventListener("popstate", onChange)
  return () => {
    window.removeEventListener("hashchange", onChange)
    window.removeEventListener("popstate", onChange)
  }
}

const readFragment = () => window.location.hash
const serverFragment = () => ""

function matchesAssetTab(status: AssetItem["rights_status"], tab: string): boolean {
  return tab === "all" || (tab === "approved" ? status === "approved" : status !== "approved")
}

type AssetSelection = {
  tab: string
  linkedAssetKey: string | null
  rightsFocus?: { assetId: string; location: string }
}

export function AssetsView({ locale, workspaceId, workspaceSlug, timezone, role, location, locations, assets, canUpload, canUploadWorkspaceWide }: AssetsViewProps) {
  const pc = copy[locale].workspaceBusiness.assets
  const router = useRouter()
  const search = useSearchParams()
  const uploadedId = search.get("uploaded")
  const uploadOpen = search.get("upload") === "photo"
  const fragment = useSyncExternalStore(subscribeToFragment, readFragment, serverFragment)
  const defaultLocationId = location === "all" ? null : locations.find((l) => l.slug === location)?.id ?? null
  const scoped = location === "all" ? assets : assets.filter((asset) => !asset.location_id || defaultLocationId === asset.location_id)
  const requestedId = uploadedId ?? /^#asset-(.+)$/.exec(fragment)?.[1]
  const linkedAsset = scoped.find(asset => asset.id === requestedId)
  const linkedAssetKey = linkedAsset ? `${location}:${linkedAsset.id}` : null
  const [selection, setSelection] = useState<AssetSelection>({ tab: "all", linkedAssetKey: null })
  const { tab } = selection
  if (selection.linkedAssetKey !== linkedAssetKey) {
    // Reveal a card once per navigation and leave later tab choices to the owner.
    setSelection({ linkedAssetKey, tab: linkedAsset && !matchesAssetTab(linkedAsset.rights_status, tab) ? "all" : tab })
  }
  const setTab = (value: string) => setSelection({ tab: value, linkedAssetKey })
  const rows = tab === "all" ? scoped : scoped.filter(asset => matchesAssetTab(asset.rights_status, tab))
  const rightsFocus = selection.rightsFocus
  const rightsFocusId = rightsFocus?.location === location && scoped.some(asset => asset.id === rightsFocus.assetId)
    ? rightsFocus.assetId : null
  const rightsLabel = (status: AssetItem["rights_status"]) => status === "approved" ? (copy[locale].workspace.packs.states.approved) : status === "rejected" ? (copy[locale].workspace.states.rejected) : pc.needsReview
  const kindLabel = (kind: AssetItem["kind"]) => kind === "image" ? pc.image : kind === "menu" ? pc.menu : pc.document
  const focusedAsset = useRef<string | null>(null)

  useEffect(() => {
    if (!linkedAssetKey) focusedAsset.current = null
    const focusId = rightsFocusId ?? (linkedAssetKey ? requestedId : null)
    if (uploadOpen || !focusId) return
    // The browser may restore scroll and focus after dispatching popstate.
    const frame = window.requestAnimationFrame(() => {
      const heading = document.getElementById(`asset-heading-${focusId}`)
      if (!heading) return
      if (rightsFocusId || linkedAssetKey !== focusedAsset.current) {
        heading.scrollIntoView({ block: "center" })
        heading.focus({ preventScroll: true })
        if (focusId === requestedId) focusedAsset.current = linkedAssetKey
      }
      if (uploadedId && focusId === uploadedId) {
        const url = new URL(window.location.href)
        url.searchParams.delete("uploaded")
        window.history.replaceState(null, "", url)
      }
    })
    return () => window.cancelAnimationFrame(frame)
  }, [linkedAssetKey, requestedId, rightsFocusId, uploadedId, uploadOpen])

  function keepUpdatedCardVisible(assetId: string, status: AssetItem["rights_status"]) {
    if (matchesAssetTab(status, tab)) return
    setSelection(current => current.tab === tab && current.linkedAssetKey === linkedAssetKey
      ? { ...current, tab: "all", rightsFocus: { assetId, location } }
      : current)
  }

  function showUploadedAsset(assetId: string, destinationId: string | null) {
    const destination = locations.find((entry) => entry.id === destinationId)?.slug ?? location
    const id = encodeURIComponent(assetId)
    const path = `/${locale}/owner/${workspaceSlug}/business/assets?uploaded=${id}`
    setTab("all")
    router.replace(`${withLocation(path, destination)}#asset-${id}`, { scroll: false })
  }

  return (
    <div className="assets-page">
      <PageIntro
        eyebrow={pc.approvedInputsAndUsage}
        title={pc.brandAssets}
        description={pc.everyAssetShowsProvenance}
        actions={<><LocationSelect locale={locale} value={location} locations={locations} className="location-select" /><AssetUploadDialog locale={locale} workspaceId={workspaceId} locations={locations.filter((l) => l.canUpload)} defaultLocationId={defaultLocationId} canUploadWorkspaceWide={canUploadWorkspaceWide} disabled={!canUpload} triggerLabel={role === "viewer" ? copy[locale].shell.access.askOwnerAction : undefined} onUploaded={showUploadedAsset} /></>}
      />
      {role === "viewer" && <RoleNotice kind="viewerAssets" locale={locale} />}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line"><TabsTrigger value="all">{pc.allAssets} <span>{scoped.length}</span></TabsTrigger><TabsTrigger value="approved">{copy[locale].workspace.packs.states.approved} <span>{scoped.filter((r) => r.rights_status === "approved").length}</span></TabsTrigger><TabsTrigger value="review">{pc.needsReview} <span>{scoped.filter((r) => r.rights_status !== "approved").length}</span></TabsTrigger></TabsList>
        <TabsContent value={tab}>
          {rows.length === 0 ? <EmptyState locale={locale} kind="noData" title={copy[locale].shell.empty.assets.title} body={copy[locale].shell.empty.assets.body} /> : (
            <div className="asset-grid">{rows.map((asset) => {
              const captionLocation = asset.location_id === null
                ? canUpload ? location : null
                : locations.find((l) => l.id === asset.location_id)?.slug ?? null
              const captionHref = role !== "viewer" && asset.inScope && asset.kind === "image" &&
                asset.rights_status === "approved" && captionLocation !== null
                ? `${withLocation(`/${locale}/owner/${workspaceSlug}/actions/new?photo=${encodeURIComponent(asset.id)}`, captionLocation)}#caption-draft`
                : null
              return <SectionCard key={asset.id} id={`asset-${asset.id}`}>
                <div className="asset-preview"><AssetPreview asset={asset} workspaceId={workspaceId} locale={locale}/></div>
                <div className="section-card-heading"><div><p className="eyebrow">{kindLabel(asset.kind)}</p><h2 id={`asset-heading-${asset.id}`} tabIndex={-1}>{asset.filename}</h2></div><Badge variant="outline">{rightsLabel(asset.rights_status)}</Badge></div>
                <dl className="asset-meta"><div><dt>{pc.rights}</dt><dd>{asset.rights_confirmed_at ? `${rightsLabel(asset.rights_status)} · ${formatDateTime(asset.rights_confirmed_at, locale, timezone)}` : pc.notConfirmedYet}</dd></div><div><dt>{copy[locale].workspace.offers.fields.location}</dt><dd>{asset.locationName ?? (copy[locale].workspace.packs.allLocations)}</dd></div><div><dt>{pc.uploaded}</dt><dd>{formatDateTime(asset.created_at, locale, timezone)}</dd></div></dl>
                <AssetRightsControls locale={locale} workspaceId={workspaceId} assetId={asset.id} rightsStatus={asset.rights_status} altText={asset.alt_text} canDecide={role !== "viewer" && asset.inScope} onRightsSaved={status => keepUpdatedCardVisible(asset.id, status)} />
                {captionHref && <Button asChild variant="outline" className="w-full"><Link href={captionHref} prefetch={false}>
                  {copy[locale].workspace.templates["social-post"].title}
                </Link></Button>}
              </SectionCard>
            })}</div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  )
}
