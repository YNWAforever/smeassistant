import { ShieldCheck, Sparkles } from "lucide-react"

import type { PrototypeLocale } from "@/lib/copy"
import { resolveStudioStarters, STUDIO_STARTER_LIMIT } from "@/lib/studio/chips"
import { formatStudioCopy, studioText } from "@/lib/studio/copy"
import type { StudioPromptChip } from "@/lib/studio/types"

/** Preserve the page's ranking. Resolve raw defaults or an empty list while switching shops. */
export function StudioEmptyState({
  locale,
  workspaceName,
  chips,
  draftText,
  hasEvidence,
  disabled = false,
  onStarter,
}: {
  locale: PrototypeLocale
  workspaceName: string
  chips: StudioPromptChip[]
  draftText: string
  hasEvidence: boolean
  disabled?: boolean
  onStarter: (message: string) => void
}) {
  const t = studioText(locale)
  const starters = chips.length && chips.length <= STUDIO_STARTER_LIMIT
    ? chips
    : resolveStudioStarters({ defaults: t.empty.starters, briefing: chips })
  return (
    <div className="studio-empty">
      <div className="studio-empty-inner">
        <p className="eyebrow"><Sparkles aria-hidden="true" /> {t.empty.eyebrow} · {workspaceName}</p>
        <h2>{t.empty.title}</h2>
        <p className="studio-empty-body">{t.empty.body}</p>
        <ul className="studio-starters" aria-label={t.empty.eyebrow}>
          {starters.map((chip) => (
            <li key={chip.id}>
              <button type="button" className="studio-starter" disabled={disabled} onClick={() => onStarter(chip.message)}>
                <span>{(draftText || hasEvidence) && !draftText.includes(chip.message)
                  ? formatStudioCopy(t.empty.appendStarter, { label: chip.label })
                  : chip.label}</span>
              </button>
            </li>
          ))}
        </ul>
        <p className="studio-boundary"><ShieldCheck aria-hidden="true" /> {t.empty.boundary}</p>
      </div>
    </div>
  )
}
