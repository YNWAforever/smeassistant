import { TemplateIcon } from "@/components/workspace/template-icon"
import Link from "next/link"
import { ArrowLeft, Sparkles } from "lucide-react"
import { resolveText } from "@/lib/domain"
import { returnToActionQueueHref } from "@/lib/workspace/action-queue-links"
import { actionDescription } from "@/lib/workspace/format"
import type { ActionEditor } from "./use-action-editor"

export function DetailHeader({ ed, queueReturn }: { ed: ActionEditor; queueReturn?: string }) {
  const { ac, action, base, embedded, locale, location, studioHref } = ed
  return <>
    {!embedded && <div className="action-detail-toolbar"><Link href={returnToActionQueueHref(base, location, queueReturn)} className="back-link"><ArrowLeft /> {ac.toolbar.back}</Link>{studioHref && <Link className="back-link" href={studioHref}><Sparkles aria-hidden="true" /> {ac.toolbar.continueInStudio}</Link>}</div>}
    <header className="action-detail-header"><TemplateIcon templateKey={action.templateKey} size="lg" /><div>
      {embedded ? <h2>{resolveText(action.title, locale)}</h2> : <h1>{resolveText(action.title, locale)}</h1>}
      <p className="break-words">{actionDescription(action, locale)}</p>
    </div></header>
  </>
}
