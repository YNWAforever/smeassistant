import Link from "next/link"
import { ArrowRight, CalendarClock, CircleDashed } from "lucide-react"
import type { ReactNode } from "react"

import { SectionCard } from "@/components/product-ui"
import type { PrototypeLocale } from "@/lib/copy"
import { fill } from "@/lib/copy-ui"
import { resultsNextCopy } from "@/lib/copy-results-next"
import { formatDay, withLocation } from "@/lib/workspace/format"
import { ageUnit, type ResultsNextStep } from "@/lib/workspace/results-next-step"

/** "8 weeks ago" in the owner's language; "today" for a scan from today. */
export function scanAgeLabel(ageDays: number, locale: PrototypeLocale): string {
  const t = resultsNextCopy[locale].age
  if (ageDays === 0) return t.today
  const { unit, n } = ageUnit(ageDays)
  return fill(t[unit], { n })
}

/**
 * The Results page's next step (owner-journey QA F-06, F-07): the scan's age,
 * what it could not check with the fix for each, and the way to scan again
 * this person actually has. `rescanButton` is the existing RescanButton, built
 * by the page, which keeps its consent dialog and server-side gate.
 */
export function ResultsNextStepCard({ locale, workspaceSlug, locationSlug, timezone, step, rescanButton }: {
  locale: PrototypeLocale
  workspaceSlug: string
  locationSlug: string
  timezone: string
  step: ResultsNextStep
  rescanButton?: ReactNode
}) {
  const t = resultsNextCopy[locale]
  const base = `/${locale}/owner/${workspaceSlug}`
  // Only Instagram and Google can be set on the connections page. There is no
  // website editor for owners yet, so that gap says who adds it instead of
  // linking somewhere that cannot (Codex review on #209).
  const fixableInConnections = step.gaps.some((gap) => gap.fix === "add_instagram" || gap.fix === "connect_google")
  return (
    <SectionCard className={`results-next-step${step.stale ? " results-next-step--stale" : ""}`}>
      <p className="eyebrow">{t.eyebrow}</p>
      <h2>{step.stale ? t.staleTitle : t.freshTitle}</h2>
      <p className="results-next-age"><CalendarClock aria-hidden="true" /> {fill(t.lastScan, { date: formatDay(step.observedAt, locale, timezone), age: scanAgeLabel(step.ageDays, locale) })}</p>
      {step.stale && <p>{t.staleBody}</p>}
      <div className="results-next-rescan">
        {step.rescan === "button" && rescanButton}
        {step.rescan === "upgrade" && <p>{t.upgrade} <Link href={`${base}/settings/plan`}>{t.upgradeLink}<ArrowRight aria-hidden="true" /></Link></p>}
        {step.rescan === "ask_owner" && <p>{t.askOwner}</p>}
      </div>
      {step.gaps.length > 0 && (
        <div className="results-next-gaps">
          <h3>{t.gapsTitle}</h3>
          <p className="limitation-note">{t.gapsLead}</p>
          <ul>
            {step.gaps.map((gap) => (
              <li key={gap.source}>
                <CircleDashed aria-hidden="true" />
                <span><strong>{t.sources[gap.source]}</strong> {t.fixes[gap.fix]}</span>
              </li>
            ))}
          </ul>
          {fixableInConnections && <Link href={withLocation(`${base}/business/integrations`, locationSlug)}>{t.fixLink}<ArrowRight aria-hidden="true" /></Link>}
        </div>
      )}
    </SectionCard>
  )
}
