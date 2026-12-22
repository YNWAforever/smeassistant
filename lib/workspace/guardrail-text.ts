import { copy, type PrototypeLocale } from "@/lib/copy"
import { fill } from "@/lib/copy-ui"
import { classifyGuardrailWarning, type GuardrailFlag } from "@/lib/workspace/version-meta"

/**
 * Who reads the warning. An approver (the workspace action detail) is told to
 * check before approving; a visitor of the unsaved preview (P4.5) has nothing
 * to approve, so the two "check it" lines say "before using it" instead.
 */
export type GuardrailAudience = "approver" | "visitor"

const ownerLanguage = {
  en: {
    noPhoto: "This post is text only. If you add a photo, include a short description.",
    googleButton: "Choose a button for your Google Business post before publishing.",
    noName: "The revised post leaves out the shop name.",
    revision: "your edit request", description: "photo description", booking: "booking instructions",
  },
  "zh-HK": {
    noPhoto: "呢篇係純文字帖文。如果加相片，記得補上簡短描述。",
    googleButton: "發佈前，請揀好 Google 商家帖文要用嘅按鈕。",
    noName: "修改後嘅帖文冇寫店名。",
    revision: "修改要求", description: "相片描述", booking: "訂座指示",
  },
  "zh-TW": {
    noPhoto: "這是純文字貼文。若加上照片，請補上簡短描述。",
    googleButton: "發布前，請先選擇 Google 商家貼文要使用的按鈕。",
    noName: "修改後的貼文已省略店名。",
    revision: "修改要求", description: "照片描述", booking: "訂位指示",
  },
}

// Translate recognisable model notes at display time. Preserve unrelated
// review advice and never rewrite the approved body or stored evidence.
export function ownerNotes(notes: readonly string[], locale: PrototypeLocale): string[] {
  const t = ownerLanguage[locale]
  const translated = notes.map(note => {
    const flag = classifyGuardrailWarning(note)
    if (flag) return guardrailText(flag, locale)
    const text = note.trim()
    if (/^(?:No (?:photo_alt_text|alt_text|photo description) (?:was )?(?:supplied|provided)(?:, so no alt_text (?:is|was) included)?\.?|本稿為純文字貼文，未提供或描述照片。)$/i.test(text)) return t.noPhoto
    if (/^(?:The )?Google Business button type (?:is )?not specified(?: in the evidence)?[;.]\s*confirm it before publishing\.?$/i.test(text)) return t.googleButton
    if (/^此稿依\s*refinement\s*省略店名，且未加入任何未確認的(?:食材|過敏原|價格|日期|容量|政策|法律聲明|、|或)+。$/i.test(text)) return t.noName
    return note.replace(/\b(?:campaign\.)?refinement\b/gi, t.revision)
      .replace(/\b(?:offer\.)?(?:photo_)?alt_text\b/gi, t.description)
      .replace(/\b(?:campaign\.brief\.)?bookingInstruction\b/gi, t.booking)
  })
  return [...new Set(translated)]
}

/** The agents' warning vocabulary, in words an approver (or a preview visitor) can act on. */
export function guardrailText(flag: GuardrailFlag, locale: PrototypeLocale, audience: GuardrailAudience = "approver"): string {
  const t = copy[locale].workspaceLabels.guardrails
  const detail = { detail: flag.detail ?? "" }
  switch (flag.code) {
    case "offer_price_mismatch":
      return t.offerPriceMismatch
    case "offer_dates_missing":
      return t.offerDatesMissing
    case "offer_prohibited_term":
      return t.offerProhibitedTerm
    case "unexpected_link":
      return t.unexpectedLink[audience]
    case "unconfirmed_claim":
      return t.unconfirmedClaim[audience]
    case "prohibited_term":
      return fill(t.prohibitedTerm, detail)
    case "compensation_promise":
      return t.compensationPromise
    case "alt_text_missing":
      return t.altTextMissing
    case "too_many_hashtags":
      return t.tooManyHashtags
    case "jsonld_missing":
      return t.jsonldMissing
    case "jsonld_invalid":
      return t.jsonldInvalid
    case "jsonld_mismatch":
      return t.jsonldMismatch
    case "title_too_long":
      return fill(t.titleTooLong, detail)
    case "bio_too_long":
      return fill(t.bioTooLong, detail)
    default:
      return fill(t.bodyTooLong, detail)
  }
}

/**
 * Raw warning codes as visitor text (P4.5, ruling R13): known codes are
 * translated, repeats collapse, and anything unrecognised (the model's own
 * free-text notes) is dropped rather than shown raw.
 */
export function visitorWarningTexts(warnings: readonly string[], locale: PrototypeLocale): string[] {
  const texts: string[] = []
  for (const warning of warnings) {
    const flag = classifyGuardrailWarning(warning)
    // The preview's default brand has no prohibited terms, so a prohibited_term warning could only
    // be the model's own text, whose detail is not ours to echo.
    if (!flag || flag.code === "prohibited_term") continue
    const text = guardrailText(flag, locale, "visitor")
    if (!texts.includes(text)) texts.push(text)
  }
  return texts
}
