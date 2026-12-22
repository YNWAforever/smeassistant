"use client"

import { useEffect, useState } from "react"
import type { StudioCampaignInputs } from "@/lib/studio/campaign"
import { readStudioCampaignInputs } from "@/lib/studio/client"
import type { DraftSlot } from "./draft-session"

type Options = {
  slot: DraftSlot
  locationSlug: string
  navigation: number
  deniedOperation: number
  initial?: StudioCampaignInputs | null
  requested: boolean
  confirmChat: (chat: string, signal: AbortSignal) => Promise<boolean>
  revoke: () => void
}

// Only the initial page can supply the initial selector. A new rail selection
// or a marker uncovered by pagination needs the active chat's own authorization.
export function useCampaignInputs({ slot, locationSlug, navigation, deniedOperation, initial, requested, confirmChat, revoke }: Options) {
  const { userId, workspaceId, conversationId, locationId, locale } = slot
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; inputs?: StudioCampaignInputs; unavailable?: boolean }>()
  const key = JSON.stringify([userId, workspaceId, locationId, locationSlug, conversationId, locale, navigation, deniedOperation, revision])
  const load = requested && !initial && !!conversationId
  const current = result?.key === key ? result : undefined
  useEffect(() => {
    if (!load || !conversationId || current) return
    const controller = new AbortController()
    const { signal } = controller
    void readStudioCampaignInputs({ userId, workspaceId, locationId, locationSlug, conversationId, locale }, signal)
      .then(async response => {
        if (signal.aborted) return
        if (response.ok) setResult({ key, inputs: response.data })
        else if (response.status === 404) {
          const unavailable = await confirmChat(conversationId, signal)
          if (!signal.aborted) setResult({ key, unavailable })
        } else if ([401, 403].includes(response.status)) revoke()
        else setResult({ key })
      })
    return () => controller.abort()
  }, [key, load, current, userId, workspaceId, locationId, locationSlug, conversationId, locale, confirmChat, revoke])
  return {
    inputs: initial ?? (load ? current?.inputs : undefined),
    loading: load && !current,
    unavailable: load && current?.unavailable,
    disconnected: load && !!current && !current.inputs && !current.unavailable,
    retry: () => setRevision(value => value + 1),
  }
}
