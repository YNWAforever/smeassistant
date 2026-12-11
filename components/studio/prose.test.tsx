// @vitest-environment jsdom
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"

import { StudioProse, plainProse, proseBlocks, stripEvidenceRefs } from "./prose"

describe("stripEvidenceRefs", () => {
  it.each([
    ["Your site has no FAQ schema (ev:9) yet.", "Your site has no FAQ schema yet."],
    ["AI citations = 0 across 4 runs (ev:5, ev:3, ev:4).", "AI citations = 0 across 4 runs."],
    ["11 of 15 checks passed, ev:7/ev:8.", "11 of 15 checks passed."],
    ["(11 of 15 checks passed, ev:7/ev:8)", "(11 of 15 checks passed)"],
    ["3 competitors above you — ev:3, ev:4, ev:5, ev:6).", "3 competitors above you)."],
    ["coverage 25% (ev:2). In plain words", "coverage 25%. In plain words"],
  ])("cleans %s", (input, expected) => {
    expect(stripEvidenceRefs(input)).toBe(expected)
  })

  it("leaves text without ids alone", () => {
    expect(stripEvidenceRefs("Prevention (every visit) matters.")).toBe("Prevention (every visit) matters.")
    expect(stripEvidenceRefs("Sales (-5%) and a pre- or post-visit note.")).toBe("Sales (-5%) and a pre- or post-visit note.")
  })
})

describe("proseBlocks", () => {
  it("groups paragraphs, bullets and numbered lists", () => {
    expect(proseBlocks("Why:\n\n- one\n- two\n\nGive me:\n1. what you sell\n2. hours")).toEqual([
      { kind: "p", text: "Why:" },
      { kind: "ul", items: ["one", "two"] },
      { kind: "p", text: "Give me:" },
      { kind: "ol", items: ["what you sell", "hours"] },
    ])
  })

  it("keeps single line breaks inside a paragraph and turns headings into bold", () => {
    expect(proseBlocks("## Draft\nLine one\nLine two")).toEqual([{ kind: "p", text: "**Draft**\nLine one\nLine two" }])
  })
})

describe("StudioProse", () => {
  it("renders bold as <strong> and never shows the markers or ids", () => {
    const { container } = render(<StudioProse text={"**Do this first:** add FAQ answers (ev:9).\n\n- **3 competitors** sit above you"} />)
    expect(screen.getByText("Do this first:").tagName).toBe("STRONG")
    expect(screen.getByText("3 competitors").tagName).toBe("STRONG")
    expect(container.querySelector("ul li")).not.toBeNull()
    expect(container.textContent).not.toContain("**")
    expect(container.textContent).not.toContain("ev:9")
  })

  it("treats markup as text, not HTML", () => {
    const { container } = render(<StudioProse text={"<img src=x onerror=alert(1)> **ok**"} />)
    expect(container.querySelector("img")).toBeNull()
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>")
  })

  it("renders nothing for an id-only reply", () => {
    const { container } = render(<StudioProse text={"(ev:1)"} />)
    expect(container.firstChild).toBeNull()
  })
})

describe("plainProse", () => {
  it("is what Copy puts on the clipboard: no markers, no ids", () => {
    expect(plainProse("**First:** fix FAQ (ev:9).\n\n- `owner facts` needed\n1. phone")).toBe("First: fix FAQ.\n\n- owner facts needed\n\n1. phone")
  })
})
