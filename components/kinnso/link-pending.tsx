"use client"

import { useLinkStatus } from "next/link"
import { ArrowRight, LoaderCircle } from "lucide-react"

import { copy, type PrototypeLocale } from "@/lib/copy"

/**
 * The arrow at the end of a link that opens a task. While the task page loads
 * it turns into a spinner, so a tap gets an answer at once (QA F-12: opening a
 * task took over a second with no feedback). A route `loading.tsx` cannot do
 * this for task pages: streaming would turn their hard 404 into a soft one.
 * Must be rendered inside a next/link `<Link>`.
 */
export function LinkPendingArrow({ locale }: { locale: PrototypeLocale }) {
  const { pending } = useLinkStatus()
  if (!pending) return <ArrowRight aria-hidden="true" />
  return (
    <>
      <LoaderCircle className="animate-spin" aria-hidden="true" data-link-pending="" />
      <span className="sr-only" role="status">{copy[locale].ui.states.loading}</span>
    </>
  )
}
