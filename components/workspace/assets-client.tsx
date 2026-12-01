"use client"

import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState, useTransition } from "react"
import { BadgeCheck, LoaderCircle, Plus, Upload, X } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { copy, type PrototypeLocale } from "@/lib/copy"
import type { AssetKind } from "@/lib/workspace/assets"
import { ALLOWED_ASSET_MIME, isAllowedMime, MAX_ASSET_ALT_TEXT_LENGTH, MAX_ASSET_BYTES } from "@/lib/workspace/asset-upload-policy"
import { setAssetRights, uploadAsset, type ClientResult } from "@/lib/workspace/client"
import { fill } from "@/lib/copy-ui"
import type { WorkspaceBusinessCopy } from "@/lib/copy-workspace-business"

const ACCEPT = Object.keys(ALLOWED_ASSET_MIME).join(",")
const pendingButtonClass = "aria-disabled:pointer-events-none aria-disabled:opacity-50"
type UploadError = { field: "file" | "form"; message: string }
type RightsDecision = "approved" | "rejected"

function failureMessage(result: Extract<ClientResult<unknown>, { ok: false }>, text: WorkspaceBusinessCopy["assets"]): string {
  if (result.error === "offline" || result.error === "network") return text.unreachable
  if (result.status === 403) return text.forbidden
  if (result.status === 413 || result.error === "file_too_large") return text.tooLarge
  if (result.status === 415 || result.error === "unsupported_type") return text.unsupportedType
  if (result.error === "empty_file") return text.emptyFile
  if (result.error === "file_required") return text.chooseAFileFirst
  if (result.status === 429) return text.tooManyUploads
  return fill(text.theRequestFailed, { error: result.error })
}

export function AssetUploadDialog({ locale, workspaceId, locations, defaultLocationId, canUploadWorkspaceWide, disabled, triggerLabel, onUploaded }: {
  locale: PrototypeLocale
  workspaceId: string
  locations: Array<{ id: string; name: string }>
  defaultLocationId: string | null
  canUploadWorkspaceWide: boolean
  disabled: boolean
  triggerLabel?: string
  onUploaded: (assetId: string, locationId: string | null) => void
}) {
  const pc = copy[locale].workspaceBusiness.assets
  const requestedOpen = useSearchParams().get("upload") === "photo"
  const fileRef = useRef<HTMLInputElement>(null)
  const uploadRef = useRef<HTMLButtonElement>(null)
  const uploadPending = useRef(false)
  const uploadKey = useRef<string | null>(null)
  const completedUpload = useRef<{ assetId: string; destinationId: string | null } | null>(null)
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState<AssetKind>("image")
  const [selectedLocationId, setSelectedLocationId] = useState<string | null>(null)
  const [altText, setAltText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<UploadError | null>(null)
  const fileError = error?.field === "file" ? error.message : null
  const locationId = selectedLocationId ?? defaultLocationId ?? "all"
  const locationAllowed = locationId === "all" ? canUploadWorkspaceWide : locations.some(location => location.id === locationId)

  useEffect(() => {
    const upload = uploadRef.current
    if (!error || busy || !upload) return
    const { activeElement, body } = upload.ownerDocument
    if (activeElement !== body && activeElement !== upload) return
    if (error.field === "file") fileRef.current?.focus()
    else if (activeElement === body) upload.focus()
  }, [error, busy])

  function changeOpen(next: boolean) {
    if (!next) {
      uploadKey.current = null
      setError(null)
      setKind("image")
      setSelectedLocationId(null)
      setAltText("")
      if (fileRef.current) fileRef.current.value = ""
      if (requestedOpen) {
        const url = new URL(window.location.href)
        url.searchParams.delete("upload")
        window.history.replaceState(null, "", url)
      }
    }
    setOpen(next)
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Keep Upload focusable while pending and ignore repeated submissions.
    if (disabled || uploadPending.current || !locationAllowed) return
    const file = fileRef.current?.files?.[0]
    const invalidFile = !file ? pc.chooseAFileFirst
      : file.size === 0 ? pc.emptyFile
      : file.size > MAX_ASSET_BYTES ? pc.tooLarge
      : file.type && !isAllowedMime(file.type) ? pc.unsupportedType
      : null
    if (!file || invalidFile) {
      setError({ field: "file", message: invalidFile ?? pc.chooseAFileFirst })
      fileRef.current?.focus()
      return
    }
    setError(null)
    const key = uploadKey.current ??= crypto.randomUUID()
    uploadPending.current = true
    setBusy(true)
    const destinationId = locationId === "all" ? null : locationId
    const result = await uploadAsset(workspaceId, {
      file, kind, location_id: destinationId, alt_text: altText.trim() || undefined, upload_key: key,
    }).finally(() => {
      uploadPending.current = false
      setBusy(false)
    })
    if (result.ok ? typeof result.data?.assetId !== "string" || !result.data.assetId : result.error === "network" || result.status >= 500) {
      setError({ field: "form", message: pc.uploadUnconfirmed })
      return
    }
    if (!result.ok) {
      const isFileError = result.status === 413 || result.status === 415 ||
        ["file_too_large", "unsupported_type", "empty_file", "file_required"].includes(result.error)
      setError({ field: isFileError ? "file" : "form", message: failureMessage(result, pc) })
      return
    }
    toast.success(pc.assetUploadedConfirmIts)
    completedUpload.current = { assetId: result.data.assetId, destinationId }
    changeOpen(false)
  }

  return (
    <Dialog open={!disabled && (open || requestedOpen)} onOpenChange={(next) => {
      if (next || !uploadPending.current) changeOpen(next)
    }}>
      <DialogTrigger asChild><Button variant="outline" disabled={disabled}><Plus /> {triggerLabel ?? pc.addAsset}</Button></DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" showCloseButton={!busy} onCloseAutoFocus={(event) => {
        const completed = completedUpload.current
        if (!completed) return
        event.preventDefault()
        completedUpload.current = null
        onUploaded(completed.assetId, completed.destinationId)
      }}>
        <form noValidate onSubmit={(event) => void submit(event)} className="field-stack">
          <DialogHeader><DialogTitle>{pc.uploadAnAsset}</DialogTitle><DialogDescription>{pc.jpegPngWebpOr}</DialogDescription></DialogHeader>
          <div className="field-stack">
            <Label htmlFor="asset-file">{pc.file}</Label>
            <Input id="asset-file" type="file" ref={fileRef} accept={ACCEPT} required disabled={busy}
              aria-invalid={fileError !== null} aria-describedby={fileError ? "asset-file-error" : undefined}
              onChange={() => setError(null)} />
            {fileError && <p id="asset-file-error" className="text-sm text-destructive" role="alert">{fileError}</p>}
          </div>
          <div className="field-stack"><Label htmlFor="asset-kind">{pc.kind}</Label><Select value={kind} disabled={busy} onValueChange={(value) => setKind(value as AssetKind)}><SelectTrigger id="asset-kind"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="image">{pc.image}</SelectItem><SelectItem value="menu">{pc.menu}</SelectItem><SelectItem value="document">{pc.document}</SelectItem></SelectContent></Select></div>
          <div className="field-stack"><Label htmlFor="asset-location">{pc.location}</Label><Select value={locationAllowed ? locationId : ""} disabled={busy} onValueChange={setSelectedLocationId}><SelectTrigger id="asset-location"><SelectValue /></SelectTrigger><SelectContent>{canUploadWorkspaceWide && <SelectItem value="all">{pc.allLocations}</SelectItem>}{locations.map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)}</SelectContent></Select></div>
          <div className="field-stack"><Label htmlFor="asset-alt">{copy[locale].workspace.inputs.alt_text}</Label><Textarea id="asset-alt" rows={2} maxLength={MAX_ASSET_ALT_TEXT_LENGTH} disabled={busy} value={altText} onChange={(event) => setAltText(event.target.value)} placeholder={pc.describeTheImageFor} /></div>
          {error?.field === "form" && <p id="asset-upload-error" className="text-sm text-destructive" role="alert">{error.message}</p>}
          <DialogFooter>
            <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>{copy[locale].workspace.offers.actions.cancel}</Button></DialogClose>
            <Button ref={uploadRef} type="submit" disabled={disabled || !locationAllowed} aria-disabled={busy}
              className={pendingButtonClass}
              aria-describedby={error?.field === "form" ? "asset-upload-error" : undefined}>
              {busy ? <LoaderCircle className="animate-spin" /> : <Upload />} {pc.upload}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

export function AssetRightsControls({ locale, workspaceId, assetId, rightsStatus, altText, canDecide, onRightsSaved }: {
  locale: PrototypeLocale
  workspaceId: string
  assetId: string
  rightsStatus: "approved" | "needs_review" | "rejected"
  altText: string | null
  canDecide: boolean
  onRightsSaved?: (status: RightsDecision) => void
}) {
  const pc = copy[locale].workspaceBusiness.assets
  const router = useRouter()
  const decisionPending = useRef(false)
  const lastDecision = useRef<{ status: RightsDecision; description: string | undefined; body: Parameters<typeof setAssetRights>[2] } | null>(null)
  const [busy, setBusy] = useState<RightsDecision | null>(null)
  const [draftDescription, setDraftDescription] = useState<string | null>(null)
  const [error, setError] = useState<{ status: RightsDecision; message: string } | null>(null)
  const [refreshing, startRefresh] = useTransition()
  const savedDescription = altText ?? ""
  const updating = busy !== null || refreshing
  const errorId = `asset-rights-error-${assetId}`

  async function decide(status: RightsDecision) {
    if (!canDecide || updating || decisionPending.current) return
    const description = draftDescription?.trim()
    const previous = lastDecision.current
    const body = previous?.status === status && previous.description === description ? previous.body : {
      rights_status: status,
      decision_key: crypto.randomUUID(),
      ...(description !== undefined && description !== savedDescription ? { alt_text: description } : {}),
    }
    lastDecision.current = { status, description, body }
    decisionPending.current = true
    setError(null)
    setBusy(status)
    const result = await setAssetRights(workspaceId, assetId, body).finally(() => {
      decisionPending.current = false
      setBusy(null)
    })
    if (result.ok ? result.data?.ok !== true || result.data.rights_status !== status : result.error === "network" || result.status >= 500) {
      setError({ status, message: pc.rightsUpdateUnavailable })
      return
    }
    if (!result.ok) {
      setError({ status, message: result.error === "rights_decision_superseded" ? pc.rightsDecisionSuperseded : failureMessage(result, pc) })
      return
    }
    lastDecision.current = null
    toast.success(status === "approved" ? pc.rightsConfirmedThisAsset : pc.rightsRejectedForThis)
    startRefresh(() => {
      onRightsSaved?.(status)
      setDraftDescription(null)
      router.refresh()
    })
  }

  return (
    <div className="field-stack">
      <Label htmlFor={`alt-${assetId}`}>{copy[locale].workspace.inputs.alt_text}</Label>
      <Textarea id={`alt-${assetId}`} rows={2} maxLength={MAX_ASSET_ALT_TEXT_LENGTH} value={draftDescription ?? savedDescription}
        onChange={(event) => {
          const value = event.target.value
          setDraftDescription(value === savedDescription ? null : value)
        }} disabled={!canDecide || updating} />
      {error && <p id={errorId} className="text-sm text-destructive" role="alert">{error.message}</p>}
      <div className="draft-editor-actions">
        <Button className={`w-full ${pendingButtonClass}`} variant={rightsStatus === "approved" ? "outline" : "default"}
          disabled={!canDecide} aria-disabled={updating || undefined} aria-describedby={error?.status === "approved" ? errorId : undefined}
          onClick={() => void decide("approved")}>
          {busy === "approved" ? <LoaderCircle className="animate-spin" /> : <BadgeCheck />} {rightsStatus === "approved" ? pc.reConfirmRights : pc.confirmRights}
        </Button>
        <Button className={`w-full ${pendingButtonClass}`} variant="ghost" disabled={!canDecide || rightsStatus === "rejected"}
          aria-disabled={updating || undefined} aria-describedby={error?.status === "rejected" ? errorId : undefined}
          onClick={() => void decide("rejected")}>
          {busy === "rejected" ? <LoaderCircle className="animate-spin" /> : <X />} {pc.reject}
        </Button>
      </div>
    </div>
  )
}
