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
  revoke: () => void
}

// Only the initial page can supply the initial selector. A new rail selection
// or a marker uncovered by pagination needs the active chat's own authorization.
export function useCampaignInputs({ slot, locationSlug, navigation, deniedOperation, initial, requested, revoke }: Options) {
  const { userId, workspaceId, conversationId, locationId, locale } = slot
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ key: string; inputs?: StudioCampaignInputs }>()
  const key = JSON.stringify([userId, workspaceId, locationId, locationSlug, conversationId, locale, navigation, deniedOperation, revision])
  const load = requested && !initial && !!conversationId
  const current = result?.key === key ? result : undefined
  useEffect(() => {
    if (!load || !conversationId || current) return
    const controller = new AbortController()
    const { signal } = controller
    void readStudioCampaignInputs({ userId, workspaceId, locationId, locationSlug, conversationId, locale }, signal)
      .then(response => {
        if (signal.aborted) return
        if (response.ok) setResult({ key, inputs: response.data })
        else if ([401, 403, 404].includes(response.status)) revoke()
        else setResult({ key })
      })
    return () => controller.abort()
  }, [key, load, current, userId, workspaceId, locationId, locationSlug, conversationId, locale, revoke])
  return {
    inputs: initial ?? (load ? current?.inputs : undefined),
    loading: load && !current,
    disconnected: load && !!current && !current.inputs,
    retry: () => setRevision(value => value + 1),
  }
}
