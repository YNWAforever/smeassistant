import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { ReviewSheet } from "./review-sheet"

describe("review sheet", () => {
  it("puts the saved source and the saved draft together before one exact-version decision", () => {
    const html = renderToStaticMarkup(
      <ReviewSheet
        eyebrow="Approval decision"
        title="Reply to a Google review"
        versionName="Version 2"
        sourceLabel="Source finding"
        sourceText="A customer mentioned the Saturday wait."
        draftLabel="Draft"
        draftText="Thanks for visiting; we are sorry the wait was long."
        note="Approval applies only to this immutable version."
        footer={<button type="button">Confirm this version</button>}
      />,
    )
    expect(html).toContain("Approval decision")
    expect(html).toContain("Version 2")
    expect(html).toContain("A customer mentioned the Saturday wait.")
    expect(html).toContain("Thanks for visiting; we are sorry the wait was long.")
    expect(html).toContain("Approval applies only to this immutable version.")
    expect(html).toContain("Confirm this version")
    expect(html).not.toContain("auto-publish")
  })

  it("does not render an empty source or an empty draft section", () => {
    const html = renderToStaticMarkup(
      <ReviewSheet
        eyebrow="Approval decision"
        title="Reply"
        versionName="Version 1"
        sourceLabel="Source finding"
        sourceText=""
        draftLabel="Draft"
        draftText=""
        note="One decision."
        footer={<button type="button">Confirm</button>}
      />,
    )
    expect(html).not.toContain("review-sheet-source")
    expect(html).not.toContain("review-sheet-draft")
  })
})
