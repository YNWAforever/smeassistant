import { Fragment, type ReactNode } from "react"

/**
 * Owner-facing rendering of a Kinnso answer (owner-journey QA F-03).
 *
 * The model writes light markdown and, despite the prompt, sometimes cites
 * evidence ids in prose ("(ev:9)"). Owners saw both literally. This renders the
 * small subset the prompt allows -- paragraphs, "- " and "1. " lists, **bold** --
 * as React elements (never HTML), and drops evidence ids: the evidence panel
 * already lists the sources. Anything else stays plain text.
 */

const REF = String.raw`ev:\d+`
const REF_LIST = new RegExp(String.raw`\b${REF}(?:\s*(?:[,/&]|and)\s*${REF})*\b`, "gi")

/** Removes evidence ids and the punctuation they leave behind. */
export function stripEvidenceRefs(text: string): string {
  return text
    .replace(REF_LIST, "")
    .replace(/\(\s*[,;:—–]?\s*\)/g, "")
    .replace(/\s*[,;:—–]\s*\)/g, ")")
    .replace(/\(\s*[,;:—–]\s*/g, "(")
    .replace(/[ \t]+([,.;:!?)])/g, "$1")
    .replace(/[,;:\u2014\u2013]+([.!?])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
}

type Block =
  | { kind: "p"; text: string }
  | { kind: "ul" | "ol"; items: string[] }

const BULLET = /^\s*[-*•]\s+(.*)$/
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/
const HEADING = /^\s*#{1,6}\s+(.*)$/

export function proseBlocks(text: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flush = () => {
    const joined = paragraph.join("\n").trim()
    if (joined) blocks.push({ kind: "p", text: joined })
    paragraph = []
  }
  for (const raw of stripEvidenceRefs(text).split(/\r?\n/)) {
    const bullet = BULLET.exec(raw), numbered = bullet ? null : NUMBERED.exec(raw)
    if (bullet || numbered) {
      flush()
      const kind = bullet ? "ul" : "ol"
      const item = (bullet ?? numbered)![1].trim()
      const last = blocks.at(-1)
      if (last && last.kind === kind) last.items.push(item)
      else blocks.push({ kind, items: [item] })
      continue
    }
    if (!raw.trim()) { flush(); continue }
    const heading = HEADING.exec(raw)
    paragraph.push(heading ? `**${heading[1].trim()}**` : raw)
  }
  flush()
  return blocks
}

/** **bold** becomes <strong>; backticks are dropped; nothing else is interpreted. */
function inline(text: string): ReactNode[] {
  return text.replace(/`([^`]*)`/g, "$1").split(/(\*\*[^*\n]+\*\*)/g).map((piece, index) =>
    /^\*\*[^*\n]+\*\*$/.test(piece)
      ? <strong key={index}>{piece.slice(2, -2)}</strong>
      : <Fragment key={index}>{piece}</Fragment>)
}

/** The text the Copy button puts on the clipboard: no ids, no markdown markers. */
export function plainProse(text: string): string {
  return proseBlocks(text).map((block) => block.kind === "p"
    ? block.text
    : block.items.map((item, index) => `${block.kind === "ol" ? `${index + 1}.` : "-"} ${item}`).join("\n"))
    .join("\n\n").replace(/\*\*([^*\n]+)\*\*/g, "$1").replace(/`([^`]*)`/g, "$1")
}

export function StudioProse({ text, className = "" }: { text: string; className?: string }) {
  const blocks = proseBlocks(text)
  if (!blocks.length) return null
  return (
    <div className={`studio-message-prose ${className}`.trim()} dir="auto">
      {blocks.map((block, index) => block.kind === "p"
        ? <p key={index} className="studio-message-text">{inline(block.text)}</p>
        : block.kind === "ul"
          ? <ul key={index} className="studio-message-list">{block.items.map((item, i) => <li key={i}>{inline(item)}</li>)}</ul>
          : <ol key={index} className="studio-message-list">{block.items.map((item, i) => <li key={i}>{inline(item)}</li>)}</ol>)}
    </div>
  )
}
