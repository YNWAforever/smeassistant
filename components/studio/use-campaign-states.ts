"use client"

import { useSearchParams } from "next/navigation"
import { useEffect, useState } from "react"
import type { CampaignState } from "@/lib/studio/campaign-state"
import { isKnownStudioPart, readStudioCampaigns, readStudioConversation } from "@/lib/studio/client"
import { STUDIO_MESSAGE_PAGE, type StudioCampaignPart, type StudioMessage } from "@/lib/studio/types"
import type { DraftSlot, StudioDraft } from "./draft-session"

type Snapshot = { key: string; rows: Map<string, CampaignState>; disconnected: boolean }

// Imported notes are plain user text. Neither their text nor a part embedded
// in another message type is a live reference.
export function campaignMarker(message: StudioMessage, chat: string | null) {
  const part = message.parts[0]
  if (message.conversationId === chat && message.role === "user" && message.parts.length === 1 &&
      part?.kind === "campaign" && isKnownStudioPart(part)) return part
}

export function useCampaignStates(
  slot: DraftSlot, messages: StudioMessage[], submitted: StudioDraft["campaignRequest"],
  suspended: boolean, writable: boolean, revoke: () => void,
) {
  const { workspaceId, conversationId, locationId } = slot
  const params = useSearchParams()
  const [revision, refresh] = useState(0)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const markers = new Map<string, StudioCampaignPart>()
  for (const message of messages) {
    const marker = campaignMarker(message, conversationId)
    if (marker) markers.set(marker.requestId, marker)
  }
  const ids = new Set(markers.keys())
  if (submitted) ids.add(submitted.requestId)
  const requests = [...ids].join(",")
  const review = params?.get("review")
  const key = JSON.stringify([workspaceId, locationId, conversationId, writable, requests, revision, review, params?.get("version")])
  const current = snapshot?.key === key ? snapshot : undefined

  useEffect(() => {
    if (!conversationId || !requests || suspended) return
    const controller = new AbortController()
    const { signal } = controller
    async function load(chat: string) {
      const rows = new Map<string, CampaignState>()
      const pending = requests.split(",")
      while (pending.length) {
        const page = pending.splice(0, STUDIO_MESSAGE_PAGE)
        const response = await readStudioCampaigns(workspaceId, chat, page, signal)
        if (signal.aborted) return
        if (!response.ok) {
          if (response.status === 401 || response.status === 403) return revoke()
          // A cohort rollback and revoked conversation both return 404.
          // Only keep the ordinary thread after independently checking access.
          if (response.status === 404) {
            const detail = await readStudioConversation(workspaceId, chat, { limit: 1, signal })
            if (signal.aborted) return
            if (!detail.ok || detail.data.conversation.id !== chat || detail.data.conversation.locationId !== locationId ||
                (writable && (detail.data.conversation.status !== "active" || detail.data.conversation.accessRole === "viewer"))) return revoke()
            for (const requestId of page) rows.set(requestId, { requestId, status: "unavailable" })
            continue
          }
          setSnapshot({ key, rows: new Map(), disconnected: true })
          return
        }
        for (const row of response.data) rows.set(row.requestId, row)
      }
      setSnapshot({ key, rows, disconnected: false })
    }
    void load(conversationId)
    return () => controller.abort()
  }, [conversationId, workspaceId, locationId, requests, key, suspended, writable, revoke])

  useEffect(() => {
    if (!current || review || document.querySelector('[aria-modal="true"]')) return
    const id = window.location.hash.slice(1)
    if (!id.startsWith("studio-campaign-") || !current.rows.has(id.slice("studio-campaign-".length))) return
    const target = document.getElementById(id)
    if (target) {
      target.focus()
      window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search)
    }
  }, [current, review])

  function resolve(requestId: string): CampaignState | undefined {
    const row = current?.rows.get(requestId)
    if (!row || row.status === "unavailable") return row
    const marker = markers.get(requestId)
    if ((marker && (marker.actionId !== row.actionId || marker.runId !== row.runId)) ||
        (submitted?.requestId === requestId && submitted.actionId !== row.actionId)) {
      return { requestId, status: "unavailable" }
    }
    return writable ? row : { ...row, command: undefined }
  }

  const states = [...ids].map(resolve)
  return {
    markers, resolve, states, disconnected: current?.disconnected,
    loading: !!requests && !current, refresh: () => refresh(value => value + 1),
  }
}
