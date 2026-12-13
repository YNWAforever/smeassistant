"use client"

import { FileText, Paperclip, Search, Upload, X } from "lucide-react"
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import type { PrototypeLocale } from "@/lib/copy"
import { studioText } from "@/lib/studio/copy"
import { STUDIO_MAX_SEARCH_BRIEFS, type StudioCitationRef } from "@/lib/studio/types"

type DocumentWire = { id: string; title: string; truncated: boolean }
type BriefWire = {
  id: string
  approvedAt: string | null
  brief: Record<string, { title?: string }> | null
}

const DOCUMENTS_URL = (workspaceId: string, locationId: string) =>
  `/api/workspaces/${encodeURIComponent(workspaceId)}/conversation/documents?location_id=${encodeURIComponent(locationId)}`
const UPLOAD_BYTES = 128 * 1024
const UPLOAD_EXTENSIONS = ["txt", "md", "csv"]
const UPLOAD_ACCEPT = ".txt,.md,.csv,text/plain,text/markdown,text/csv"
const BRIEFS_URL = (workspaceId: string, locationId: string) =>
  `/api/workspaces/${encodeURIComponent(workspaceId)}/conversation/search?location_id=${encodeURIComponent(locationId)}`

function refKey(ref: StudioCitationRef): string {
  return ref.source === "document" ? `document:${ref.documentVersionId}` : `search_brief:${ref.searchBriefId}`
}

function readLibraryJson(response: Response): Promise<unknown> {
  if (!response.ok) return Promise.reject(Object.assign(new Error("library_failed"), { status: response.status }))
  return response.json().catch(() => Promise.reject(new Error("library_malformed_json")))
}

function parseDocumentLibrary(body: unknown): DocumentWire[] {
  if (!body || typeof body !== "object" || !Array.isArray((body as { versions?: unknown }).versions)) {
    throw new Error("library_malformed_documents")
  }
  return (body as { versions: unknown[] }).versions.filter((item): item is DocumentWire => {
    if (!item || typeof item !== "object") return false
    const candidate = item as { id?: unknown; title?: unknown }
    return typeof candidate.id === "string" && typeof candidate.title === "string"
  })
}

function parseBriefLibrary(body: unknown, locale: PrototypeLocale): Array<{ id: string; title: string }> {
  if (!body || typeof body !== "object" || !Array.isArray((body as { records?: unknown }).records)) {
    throw new Error("library_malformed_briefs")
  }
  return (body as { records: unknown[] }).records
    .filter((item): item is BriefWire => {
      if (!item || typeof item !== "object") return false
      const candidate = item as { id?: unknown; approvedAt?: unknown; brief?: unknown }
      return typeof candidate.id === "string" && typeof candidate.approvedAt === "string" && Boolean(candidate.brief) && typeof candidate.brief === "object"
    })
    .map((record) => {
      const localized = record.brief?.[locale] ?? record.brief?.en ?? null
      const title = localized && typeof localized.title === "string" ? localized.title : ""
      return title ? { id: record.id, title } : null
    })
    .filter((item): item is { id: string; title: string } => item !== null)
}

async function loadStudioEvidence(workspaceId: string, locationId: string, locale: PrototypeLocale, signal: AbortSignal) {
  const options = { credentials: "same-origin", cache: "no-store", signal } as const
  const [documents, briefs] = await Promise.all([
    fetch(DOCUMENTS_URL(workspaceId, locationId), options).then(readLibraryJson),
    fetch(BRIEFS_URL(workspaceId, locationId), options).then(readLibraryJson),
  ])
  return { documents: parseDocumentLibrary(documents), briefs: parseBriefLibrary(briefs, locale) }
}

/** Only restore ids still in this branch's library, with fresh titles and approval. */
export async function restoreStudioEvidence(workspaceId: string, locationId: string, locale: PrototypeLocale, refs: StudioCitationRef[], signal: AbortSignal) {
  const { documents, briefs } = await loadStudioEvidence(workspaceId, locationId, locale, signal)
  const current = new Map<string, StudioCitationRef>()
  for (const doc of documents) current.set(`document:${doc.id}`, { source: "document", documentVersionId: doc.id, title: doc.title, truncated: doc.truncated === true })
  for (const brief of briefs) current.set(`search_brief:${brief.id}`, { source: "search_brief", searchBriefId: brief.id, title: brief.title, truncated: false })
  return refs.flatMap(ref => current.get(refKey(ref)) ?? [])
}

/**
 * v1.1 evidence picker: attach workbench documents and approved search briefs
 * to the next Studio turn. The server re-reads every selected item in scope; the
 * picker only carries identity and title. Selection is capped at five items.
 */
export function StudioEvidencePicker({
  locale,
  workspaceId,
  locationId,
  selected,
  onChange,
  onAccessLost,
  disabled = false,
  canUpload = false,
}: {
  locale: PrototypeLocale
  workspaceId: string
  locationId: string | null
  selected: StudioCitationRef[]
  onChange: (refs: StudioCitationRef[]) => void
  onAccessLost?: () => void
  disabled?: boolean
  /** Document upload is owner-only server-side; managers and viewers can attach existing documents. */
  canUpload?: boolean
}) {
  const t = studioText(locale)
  const [open, setOpen] = useState(false)
  const [loadedLocation, setLoadedLocation] = useState<string | null>(null)
  const [failedLocation, setFailedLocation] = useState<string | null>(null)
  const [documents, setDocuments] = useState<DocumentWire[]>([])
  const [briefs, setBriefs] = useState<Array<{ id: string; title: string }>>([])
  const [uploading, setUploading] = useState(false)
  const [uploadScope, setUploadScope] = useState<{ workspaceId: string; locationId: string | null } | null>(null)
  const [uploadError, setUploadError] = useState<{ message: string; scope: { workspaceId: string; locationId: string | null } } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // Async uploads/loads may settle after React has moved on. These refs let the
  // handlers detect an unmounted picker or a scope change and drop the result,
  // and let a late upload append to the owner's *current* selection instead of
  // a snapshot taken when the file input fired. They are updated in a layout
  // effect (never during render) so a completion that lands after this commit
  // already sees the new value.
  const mounted = useRef(true)
  const locationRef = useRef(locationId)
  const selectedRef = useRef(selected)
  const uploadAbort = useRef<AbortController | null>(null)
  const uploadingRef = useRef(false)
  const uploadSequence = useRef(0)
  useLayoutEffect(() => {
    locationRef.current = locationId
    selectedRef.current = selected
  })
  // Invalidate in-flight uploads in the layout phase: a parent layout commit
  // that switches workspace/location (or unmounts this picker) must abort before
  // passive cleanup can run, otherwise a completion can land in the gap and
  // attach old-scope evidence. The sequence guard also covers A -> B -> A.
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      uploadSequence.current += 1
      uploadAbort.current?.abort()
      uploadAbort.current = null
      uploadingRef.current = false
    }
  }, [workspaceId, locationId])
  const panelId = useId()
  const atLimit = selected.length >= 5
  const briefLimit = selected.filter(ref => ref.source === "search_brief").length >= STUDIO_MAX_SEARCH_BRIEFS
  // One identity per (workspace, location). A -> B -> A produces a fresh
  // identity, so a stale upload indicator/error from the first A cannot
  // reappear when the props come back; the async guards above drop the upload.
  const scopeIdentity = useMemo(() => ({ workspaceId, locationId }), [workspaceId, locationId])
  const uploadingHere = uploading && uploadScope === scopeIdentity
  const uploadErrorHere = uploadError && uploadError.scope === scopeIdentity ? uploadError.message : null

  const loading = open && locationId !== null && loadedLocation !== locationId && failedLocation !== locationId
  const failed = locationId !== null && failedLocation === locationId
  // A failed reload of an already loaded location must not keep rendering the
  // previous success (including its empty message).
  const ready = locationId !== null && loadedLocation === locationId && failedLocation !== locationId

  useEffect(() => {
    if (!open || !locationId) return
    const requestLocation = locationId
    const controller = new AbortController()
    let active = true
    const stillCurrent = () => active && mounted.current && !controller.signal.aborted && locationRef.current === requestLocation
    // A failed or malformed library must not masquerade as "no evidence": the
    // whole load fails so the panel can show the localized error instead of the
    // empty state.
    loadStudioEvidence(workspaceId, requestLocation, locale, controller.signal)
      .then(({ documents, briefs }) => {
        if (!stillCurrent()) return
        setDocuments(documents)
        setBriefs(briefs)
        setLoadedLocation(requestLocation)
        setFailedLocation(null)
      })
      .catch((error: unknown) => {
        if (!stillCurrent()) return
        if ((error as { name?: string }).name === "AbortError") return
        if (error instanceof Error && "status" in error && [401, 403, 404].includes(Number(error.status))) onAccessLost?.()
        setFailedLocation(requestLocation)
      })
    return () => { active = false; controller.abort() }
  }, [open, locationId, workspaceId, locale, onAccessLost])

  function toggle(ref: StudioCitationRef) {
    const key = refKey(ref)
    const existing = selected.some((item) => refKey(item) === key)
    if (existing) {
      onChange(selected.filter((item) => refKey(item) !== key))
      return
    }
    if (atLimit || (ref.source === "search_brief" && briefLimit)) return
    onChange([...selected, ref])
  }

  function remove(ref: StudioCitationRef, button: HTMLButtonElement) {
    const buttons = Array.from(button.closest(".studio-evidence-head")?.querySelectorAll<HTMLButtonElement>("button") ?? [])
    const index = buttons.indexOf(button)
    // The Evidence toggle precedes the chips, so it is the final fallback.
    const target = buttons[index + 1] ?? buttons[index - 1]
    target?.focus({ preventScroll: true })
    toggle(ref)
  }

  function isSelected(ref: StudioCitationRef): boolean {
    const key = refKey(ref)
    return selected.some((item) => refKey(item) === key)
  }

  async function upload(file: File) {
    const uploadLocation = locationId
    const uploadScopeIdentity = scopeIdentity
    if (!uploadLocation || uploadingRef.current) return
    function showUploadError(message: string) {
      setUploadError({ message, scope: uploadScopeIdentity })
    }
    const extension = file.name.split(".").pop()?.toLowerCase() ?? ""
    if (!UPLOAD_EXTENSIONS.includes(extension)) {
      showUploadError(t.evidence.uploadNotText)
      return
    }
    if (file.size > UPLOAD_BYTES) {
      showUploadError(t.evidence.uploadTooLarge)
      return
    }
    const token = ++uploadSequence.current
    const controller = new AbortController()
    // `controller.signal.aborted` is part of the guard, so a layout cleanup that
    // aborts this upload is authoritative even if the rejection is late.
    const stillCurrent = () => mounted.current && !controller.signal.aborted && uploadSequence.current === token && locationRef.current === uploadLocation
    uploadAbort.current?.abort()
    uploadAbort.current = controller
    uploadingRef.current = true
    setUploading(true)
    setUploadScope(uploadScopeIdentity)
    setUploadError(null)
    try {
      const form = new FormData()
      form.set("file", file)
      form.set("location_id", uploadLocation)
      form.set("locale", locale)
      // The route takes the location from the multipart body; the URL keeps the
      // same shape as the GET so both calls are easy to audit together.
      const response = await fetch(DOCUMENTS_URL(workspaceId, uploadLocation), {
        method: "POST",
        body: form,
        credentials: "same-origin",
        signal: controller.signal,
      })
      if (!response.ok) {
        if (stillCurrent() && [401, 403, 404].includes(response.status)) onAccessLost?.()
        if (stillCurrent()) {
          showUploadError(response.status === 413 ? t.evidence.uploadTooLarge : response.status === 415 ? t.evidence.uploadNotText : t.evidence.uploadFailed)
        }
        return
      }
      let data: { version?: { id?: unknown; title?: unknown; truncated?: unknown } }
      try {
        data = (await response.json()) as { version?: { id?: unknown; title?: unknown; truncated?: unknown } }
      } catch {
        if (stillCurrent()) showUploadError(t.evidence.uploadFailed)
        return
      }
      if (typeof data.version?.id !== "string" || typeof data.version.title !== "string") {
        if (stillCurrent()) showUploadError(t.evidence.uploadFailed)
        return
      }
      // Drop completions for an unmounted picker or another branch/chat scope:
      // the parent clears/remounts evidence on those switches, so attaching here
      // would resurrect a reference the owner can no longer see.
      if (!stillCurrent()) return
      const wire: DocumentWire = { id: data.version.id, title: data.version.title, truncated: data.version.truncated === true }
      const ref: StudioCitationRef = { source: "document", documentVersionId: wire.id, title: wire.title, truncated: wire.truncated }
      setDocuments((current) => [wire, ...current.filter((document) => document.id !== wire.id)])
      // Use the selection as it is *now*, not the snapshot from when the input
      // fired: concurrent toggles/removals must not be overwritten.
      const latest = selectedRef.current
      if (latest.length >= 5) return
      if (latest.some((item) => refKey(item) === refKey(ref))) return
      onChange([...latest, ref])
    } catch (error) {
      if (!stillCurrent()) return
      if ((error as { name?: string }).name === "AbortError") return
      showUploadError(t.evidence.uploadFailed)
    } finally {
      if (uploadSequence.current === token) {
        uploadingRef.current = false
        if (mounted.current) setUploading(false)
      }
      if (uploadAbort.current === controller) uploadAbort.current = null
    }
  }

  return (
    <div className="studio-evidence">
      <div className="studio-evidence-head">
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          disabled={disabled || !locationId}
        >
          <Paperclip aria-hidden="true" />
          {t.evidence.title}
          {selected.length > 0 ? ` (${selected.length})` : ""}
        </Button>
        {selected.map((ref) => (
          <span className="studio-evidence-chip" key={refKey(ref)}>
            {ref.source === "document" ? <FileText aria-hidden="true" /> : <Search aria-hidden="true" />}
            <span>{ref.title}</span>
            <button type="button" aria-label={`${t.evidence.remove}: ${ref.title}`} onClick={(event) => remove(ref, event.currentTarget)} disabled={disabled}>
              <X aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>
      {open && (
        <div className="studio-evidence-panel" id={panelId} role="group" aria-label={t.evidence.title}>
          {!locationId ? <p>{t.evidence.hint}</p> : null}
          {locationId && loading ? <p>{t.evidence.loading}</p> : null}
          {locationId && failed ? <p role="alert">{t.evidence.failed}</p> : null}
          {ready && canUpload && (
            <div className="studio-evidence-upload">
              <input
                ref={fileInput}
                className="sr-only"
                type="file"
                accept={UPLOAD_ACCEPT}
                aria-label={t.evidence.upload}
                disabled={disabled || uploadingHere}
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ""
                  if (file) void upload(file)
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => fileInput.current?.click()}
                disabled={disabled || uploadingHere}
              >
                <Upload aria-hidden="true" />
                {uploadingHere ? t.evidence.uploading : t.evidence.upload}
              </Button>
              <span className="studio-evidence-upload-hint">{t.evidence.uploadHint}</span>
            </div>
          )}
          {uploadErrorHere && <p role="alert">{uploadErrorHere}</p>}
          {ready && documents.length === 0 && briefs.length === 0 ? <p>{t.evidence.empty}</p> : null}
          {ready && documents.length > 0 && (
            <section aria-label={t.evidence.documents}>
              <p className="studio-evidence-group">{t.evidence.documents}</p>
              <ul>
                {documents.map((document) => {
                  const ref: StudioCitationRef = { source: "document", documentVersionId: document.id, title: document.title, truncated: document.truncated };
                  return (
                    <li key={document.id}>
                      <label>
                        <input type="checkbox" checked={isSelected(ref)} onChange={() => toggle(ref)} disabled={disabled || (atLimit && !isSelected(ref))} />
                        <span>{document.title}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {ready && briefs.length > 0 && (
            <section aria-label={t.evidence.briefs}>
              <p className="studio-evidence-group">{t.evidence.briefs}</p>
              <ul>
                {briefs.map((brief) => {
                  const ref: StudioCitationRef = { source: "search_brief", searchBriefId: brief.id, title: brief.title, truncated: false };
                  return (
                    <li key={brief.id}>
                      <label>
                        <input type="checkbox" checked={isSelected(ref)} onChange={() => toggle(ref)} disabled={disabled || ((atLimit || briefLimit) && !isSelected(ref))} />
                        <span>{brief.title}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <p className="studio-evidence-limit">{t.evidence.limit}</p>
        </div>
      )}
    </div>
  )
}
