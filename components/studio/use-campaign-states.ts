"use client"

import { useSearchParams } from "next/navigation"
import { useEffect, useState } from "react"
import type { CampaignState } from "@/lib/studio/campaign-state"
import { isKnownStudioPart, readStudioCampaigns } from "@/lib/studio/client"
import { STUDIO_MESSAGE_PAGE, type StudioCampaignPart, type StudioMessage } from "@/lib/studio/types"
import type { DraftSlot, StudioDraft } from "./draft-session"

type Snapshot = { key: string; rows: Map<string, CampaignState>; disconnected: boolean; unavailable?: boolean }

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
  confirmChat: (chat: string, signal: AbortSignal) => Promise<boolean>,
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
  if (submitted) ids.add(submitted.command.requestId)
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
          const unavailable = response.status === 404 && await confirmChat(chat, signal)
          if (!signal.aborted) {
            // A disabled pilot still renders neutral placeholders. Forget all data
            // from previous pages but keep each focus target for returning owners.
            rows.clear()
            if (unavailable) {
              for (const requestId of requests.split(",")) rows.set(requestId, { requestId, status: "unavailable" })
            }
            setSnapshot({ key, rows, disconnected: !unavailable, unavailable })
          }
          return
        }
        for (const row of response.data) rows.set(row.requestId, row)
      }
      setSnapshot({ key, rows, disconnected: false })
    }
    void load(conversationId)
    return () => controller.abort()
  }, [conversationId, workspaceId, requests, key, suspended, confirmChat, revoke])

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
        (submitted?.command.requestId === requestId && submitted.actionId !== row.actionId)) {
      return { requestId, status: "unavailable" }
    }
    return writable ? row : { ...row, command: undefined }
  }

  const states = [...ids].map(resolve)
  return {
    missingRequest: submitted && current?.rows.get(submitted.command.requestId)?.status === "unavailable",
    markers, resolve, states, disconnected: current?.disconnected, unavailable: current?.unavailable,
    loading: !!requests && !current, refresh: () => refresh(value => value + 1),
  }
}
