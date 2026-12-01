"use client"

import { useEffect } from "react"

/**
 * Chrome does not scroll a focused element that is on screen but covered by a
 * fixed bar, so tabbing on a phone could land on a link hidden under the
 * workspace top bar or bottom nav (WCAG 2.4.11). On keyboard focus only, nudge
 * the page just far enough to clear whichever bar covers it.
 */
export function useFocusClearOfBars(top: string, bottom: string) {
  useEffect(() => {
    let frame = 0
    function onFocusIn(event: FocusEvent) {
      const target = event.target
      if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return
      // The browser's own focus scrolling runs after this event; measure once it has.
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => clear(target))
    }
    function clear(target: HTMLElement) {
      const box = target.getBoundingClientRect()
      const gap = 12
      const bar = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)
        if (!element || element.contains(target)) return null
        const rect = element.getBoundingClientRect()
        return rect.height > 0 && getComputedStyle(element).display !== "none" ? rect : null
      }
      const above = bar(top)
      const below = bar(bottom)
      const visibleTop = (above?.bottom ?? 0) + gap
      if (below && box.bottom > below.top - gap && box.top < below.bottom) {
        const visibleBottom = below.top - gap
        if (box.height <= visibleBottom - visibleTop) {
          window.scrollBy({ top: box.bottom - visibleBottom, behavior: "instant" })
          return
        }
        // A fragment can focus a whole form. Keep its start visible when it cannot fit between the bars.
        if (box.top < visibleTop || box.top >= visibleBottom) {
          window.scrollBy({ top: box.top - visibleTop, behavior: "instant" })
        }
        return
      }
      if (above && box.top < visibleTop && box.bottom > above.top) window.scrollBy({ top: box.top - visibleTop, behavior: "instant" })
    }
    document.addEventListener("focusin", onFocusIn)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("focusin", onFocusIn)
    }
  }, [top, bottom])
}
