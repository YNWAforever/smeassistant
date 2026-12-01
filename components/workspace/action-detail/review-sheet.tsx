import type { ReactNode, Ref } from "react"

/**
 * Shows the current review selection alongside the saved draft. The footer
 * acts on the displayed version.
 */
export function ReviewSheet({
  eyebrow,
  title,
  versionName,
  sourceLabel,
  sourceText,
  draftLabel,
  draftText,
  note,
  footer,
  headingRef,
}: {
  eyebrow: string
  title: string
  versionName: string
  sourceLabel: string
  sourceText: string
  draftLabel: string
  draftText: string
  note: string
  footer: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
}) {
  return (
    <section className="review-sheet" aria-labelledby="review-sheet-title">
      <div className="review-sheet-head">
        <p className="review-sheet-eyebrow">{eyebrow}</p>
        <span className="review-sheet-version">{versionName}</span>
      </div>
      <h2 id="review-sheet-title" ref={headingRef} tabIndex={-1}>{title}</h2>
      {sourceText && (
        <div className="review-sheet-source">
          <span>{sourceLabel}</span>
          <blockquote>{sourceText}</blockquote>
        </div>
      )}
      {draftText && (
        <div className="review-sheet-draft">
          <span>{draftLabel}</span>
          <p>{draftText}</p>
        </div>
      )}
      <div className="review-sheet-actions">{footer}</div>
      <p className="review-sheet-note">{note}</p>
    </section>
  )
}
