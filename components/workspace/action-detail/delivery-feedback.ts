import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { deliveryCopy } from "@/lib/copy-delivery"
import type { Locale } from "@/lib/locale"
import { checkExportReceipt, type ExportMode, type ExportVersionResult, type MutationActor } from "@/lib/workspace/client"
import { campaignReviewCopy } from "./campaign-copy"

export type DeliveryFeedback = { mode: ExportMode } & (
  | { outcome: "unknown" }
  | {
    outcome: "retry" | "failed" | "success"
    receipt: ExportVersionResult
    reminderFailed?: boolean
  }
)

export function deliveryMessage(feedback: DeliveryFeedback, locale: Locale) {
  const text = campaignReviewCopy[locale]
  const labels = deliveryCopy[locale]
  if (feedback.outcome === "unknown") return labels.checking
  const { mode, receipt, outcome } = feedback
  const counted = receipt.receiptCounted === true || receipt.counted === true
  const usage = receipt.usage
  const tally = usage
    ? `${text.usage} ${usage.approved_deliveries}${usage.allowance === null ? "" : ` / ${usage.allowance}`}`
    : labels.pending
  const count = counted ? text.counted : text.repeat
  if ((outcome === "retry" || outcome === "failed") && counted && mode === "copy") {
    return `${labels.counted} ${tally}${feedback.reminderFailed ? ` · ${text.reminderFailed}` : ""}`
  }
  const status = outcome === "success" ? (mode === "copy" ? text.copied : text.started)
    : outcome === "failed" ? (mode === "copy" ? text.copyFailed : text.downloadFailed)
    : labels.recorded
  return `${status} ${count} ${tally}${feedback.reminderFailed ? ` · ${text.reminderFailed}` : ""}`
}

export function useDeliveryFeedback(
  workspaceId: string, versionId: string | null, actor: MutationActor | undefined, exported: boolean,
) {
  const scope = JSON.stringify([actor?.userId, workspaceId, versionId])
  const activeDelivery = useRef<string | null>(null)
  const [current, setCurrent] = useState<{ scope: string; feedback: DeliveryFeedback | null }>({ scope, feedback: null })
  if (current.scope !== scope) setCurrent({ scope, feedback: null })
  const feedback = current.scope === scope ? current.feedback : null
  useLayoutEffect(() => {
    activeDelivery.current = versionId
    return () => { activeDelivery.current = null }
  }, [scope, versionId])
  const userId = actor?.userId
  const revoke = actor?.revoke
  useEffect(() => {
    if (!userId || !revoke || !versionId || !exported || feedback) return
    let cancelled = false
    async function restore(id: string, reader: MutationActor) {
      let fallback: { mode: ExportMode; receipt: ExportVersionResult } | null = null
      for (const mode of ["copy", "export"] as const) {
        const result = await checkExportReceipt(id, mode, reader)
        if (cancelled || !result.ok) return
        if (result.data) {
          const receipt = result.data
          if (receipt.receiptCounted || receipt.counted) {
            setCurrent(previous => previous.scope === scope && !previous.feedback
              ? { scope, feedback: { mode, receipt, outcome: "retry" } } : previous)
            return
          }
          fallback ??= { mode, receipt }
        }
      }
      const chosen = fallback
      if (chosen) setCurrent(previous => previous.scope === scope && !previous.feedback
        ? { scope, feedback: { ...chosen, outcome: "retry" } } : previous)
    }
    void restore(versionId, { userId, revoke, workspaceId })
    return () => { cancelled = true }
  }, [exported, feedback, revoke, scope, userId, versionId, workspaceId])
  return {
    activeDelivery, feedback,
    retryMode: feedback?.outcome === "failed" || feedback?.outcome === "retry" ? feedback.mode : null,
    setFeedback: (value: DeliveryFeedback | null) => setCurrent({ scope, feedback: value }),
  }
}
