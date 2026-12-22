import type { StudioCopy } from "@/lib/studio/copy"

/**
 * Every Studio error code maps to one sentence from `studioText(locale)`.
 * Unknown codes (a peer route's extra validation code, a socket failure) fall
 * back to the honest generic sentence, never to a hard-coded English string.
 */
export function studioErrorText(t: StudioCopy, code: string): string {
  const table = t.errors as unknown as Record<string, string>
  if (typeof table[code] === "string") return table[code]
  if (code === "network" || code === "offline") return t.errors.network
  if (code === "stream") return t.errors.stream
  return t.errors.unavailable
}

export type StudioBlockedCode = "ai_paused" | "ai_unavailable" | "ai_allowance_exhausted" | "ai_rate_limited" | "ai_configuration"

export function isStudioBlockedCode(code: string): code is StudioBlockedCode {
  return code === "ai_paused" || code === "ai_unavailable" || code === "ai_allowance_exhausted"
    || code === "ai_rate_limited" || code === "ai_configuration"
}

/** The failure sentence for a provider/pause state; the composer shows it in place of the hint. */
export function studioBlockedText(t: StudioCopy, code: StudioBlockedCode): string {
  if (code === "ai_paused") return t.errors.ai_paused
  if (code === "ai_unavailable") return t.notices.aiUnavailable
  return t.errors[code]
}

/** A short, localised label for the conversation list when the row has no title yet. */
export function studioConversationLabel(t: StudioCopy, title: string): string {
  const trimmed = title.trim()
  return trimmed.length > 0 ? trimmed : t.rail.untitled
}
