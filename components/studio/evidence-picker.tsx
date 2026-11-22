"use client"

import { FileText, Paperclip, Search, Upload, X } from "lucide-react"
import { useEffect, useId, useRef, useState } from "react"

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
  disabled = false,
  canUpload = false,
}: {
  locale: PrototypeLocale
  workspaceId: string
  locationId: string | null
  selected: StudioCitationRef[]
  onChange: (refs: StudioCitationRef[]) => void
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
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const panelId = useId()
  const atLimit = selected.length >= 5
  const briefLimit = selected.filter(ref => ref.source === "search_brief").length >= STUDIO_MAX_SEARCH_BRIEFS

  const loading = open && locationId !== null && loadedLocation !== locationId && failedLocation !== locationId
  const failed = locationId !== null && failedLocation === locationId
  const ready = locationId !== null && loadedLocation === locationId

  useEffect(() => {
    if (!open || !locationId) return
    const controller = new AbortController()
    let active = true
    Promise.all([
      fetch(DOCUMENTS_URL(workspaceId, locationId), { credentials: "same-origin", signal: controller.signal })
        .then(async (response) => (response.ok ? (await response.json()) as { versions?: unknown } : null))
        .then((data) => (Array.isArray(data?.versions) ? (data!.versions as DocumentWire[]).filter((item) => item && typeof item.id === "string" && typeof item.title === "string") : [])),
      fetch(BRIEFS_URL(workspaceId, locationId), { credentials: "same-origin", signal: controller.signal })
        .then(async (response) => (response.ok ? (await response.json()) as { records?: unknown } : null))
        .then((data) => (Array.isArray(data?.records) ? (data!.records as BriefWire[]) : []))
        .then((records) => records
          .filter((record) => record && typeof record.id === "string" && record.approvedAt && record.brief && typeof record.brief === "object")
          .map((record) => {
            const localized = record.brief?.[locale] ?? record.brief?.en ?? null
            const title = localized && typeof localized.title === "string" ? localized.title : ""
            return title ? { id: record.id, title } : null
          })
          .filter((item): item is { id: string; title: string } => item !== null)),
    ])
      .then(([nextDocuments, nextBriefs]) => {
        if (!active) return
        setDocuments(nextDocuments)
        setBriefs(nextBriefs)
        setLoadedLocation(locationId)
        setFailedLocation(null)
      })
      .catch((error) => {
        if (!active) return
        if ((error as { name?: string }).name !== "AbortError") setFailedLocation(locationId)
      })
    return () => { active = false; controller.abort() }
  }, [open, locationId, workspaceId, locale])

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
    if (!locationId || uploading) return
    const extension = file.name.split(".").pop()?.toLowerCase() ?? ""
    if (!UPLOAD_EXTENSIONS.includes(extension)) {
      setUploadError(t.evidence.uploadNotText)
      return
    }
    if (file.size > UPLOAD_BYTES) {
      setUploadError(t.evidence.uploadTooLarge)
      return
    }
    setUploading(true)
    setUploadError(null)
    try {
      const form = new FormData()
      form.set("file", file)
      form.set("location_id", locationId)
      form.set("locale", locale)
      // The route takes the location from the multipart body; the URL keeps the
      // same shape as the GET so both calls are easy to audit together.
      const response = await fetch(DOCUMENTS_URL(workspaceId, locationId), {
        method: "POST",
        body: form,
        credentials: "same-origin",
      })
      if (!response.ok) {
        setUploadError(response.status === 413 ? t.evidence.uploadTooLarge : response.status === 415 ? t.evidence.uploadNotText : t.evidence.uploadFailed)
        return
      }
      const data = (await response.json()) as { version?: { id?: unknown; title?: unknown; truncated?: unknown } }
      if (typeof data.version?.id !== "string" || typeof data.version.title !== "string") {
        setUploadError(t.evidence.uploadFailed)
        return
      }
      const wire: DocumentWire = { id: data.version.id, title: data.version.title, truncated: data.version.truncated === true }
      setDocuments((current) => [wire, ...current.filter((document) => document.id !== wire.id)])
      setLoadedLocation(locationId)
      if (selected.length < 5) {
        onChange([...selected, { source: "document", documentVersionId: wire.id, title: wire.title, truncated: wire.truncated }])
      }
    } catch {
      setUploadError(t.evidence.uploadFailed)
    } finally {
      setUploading(false)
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
                disabled={disabled || uploading}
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
                disabled={disabled || uploading}
              >
                <Upload aria-hidden="true" />
                {uploading ? t.evidence.uploading : t.evidence.upload}
              </Button>
              <span className="studio-evidence-upload-hint">{t.evidence.uploadHint}</span>
            </div>
          )}
          {uploadError && <p role="alert">{uploadError}</p>}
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
