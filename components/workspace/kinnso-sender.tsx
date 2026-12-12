"use client"

import { useEffect, useId, useState } from "react"
import { LockKeyhole } from "lucide-react"
import { SectionCard } from "@/components/product/layout"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { PrototypeLocale } from "@/lib/copy"
import type { Review } from "@/lib/kinnso/schema"
import type { SenderOptions } from "@/lib/kinnso/source"
import { senderCopy } from "./kinnso-copy"

async function hashCode(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("")
}

function Preview({ locale, review }: { locale: PrototypeLocale; review: Review }) {
  const t = senderCopy[locale]
  const { destination: d, snapshot: s } = review
  const o = s.offer
  const fields: [string, string | number | null][] = [
    [t.recipient, d.recipient], [t.branch, d.branch],
    [t.expiry, new Date(d.expiresAt).toLocaleString(locale, { dateStyle: "short", timeStyle: "medium" })],
    [t.business, s.businessName], [t.market, s.market], [t.location, s.locationName],
    [t.address, s.address], [t.district, s.district], [t.industry, s.industry], [t.offerTitle, o?.title ?? t.none],
  ]
  if (o) fields.push(
    [t.details, o.details], [t.terms, o.terms], [t.price, o.priceAmount === null ? null : o.currency + " " + o.priceAmount],
    [t.from, o.validFrom], [t.until, o.validUntil], [t.revision, o.revision],
  )
  return (
    <dl className="integration-meta" aria-live="polite">
      {fields.map(([name, value]) => (
        <div key={name} className={name === t.details || name === t.terms ? "col-span-full" : ""}>
          <dt>{name}</dt><dd className="whitespace-pre-wrap"><bdi>{value || "—"}</bdi></dd>
        </div>
      ))}
    </dl>
  )
}

const selectStyle = "min-h-10 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"

export function KinnsoSender({ locale, options }: { locale: PrototypeLocale; options: SenderOptions }) {
  const t = senderCopy[locale]
  const id = useId()
  const [locationId, setLocation] = useState("")
  const [offerId, setOffer] = useState("")
  const [code, setCode] = useState("")
  const [review, setReview] = useState<(Review & { remainingMs: number }) | null>(null)
  // Losing a response leaves delivery unresolved even if the code later expires.
  const [unresolved, setUnresolved] = useState<string | null>(null)
  const [approved, setApproved] = useState(false)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState("")
  const offers = options.offers?.filter(o => !o.locationId || o.locationId === locationId)
  const valid = /^ks1_[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(code)

  function invalidate(message = "") {
    setError(message)
    setReview(null)
    setApproved(false)
  }

  function clear() {
    invalidate()
    setCode("")
    setOffer("")
    setLocation("")
    setUnresolved(null)
    setSent(false)
  }

  useEffect(() => {
    if (!review) return
    const timer = window.setTimeout(() => {
      setCode("")
      invalidate(t.invalid)
    }, review.remainingMs)
    return () => window.clearTimeout(timer)
  }, [review, t.invalid])

  async function submit() {
    if (!locationId || !valid || busy || (review && !approved)) return
    setBusy(true)
    setError("")
    try {
      const body = {
        workspaceId: options.workspaceId, owner: options.owner, locationId, offerId: offerId || null,
        codeHash: await hashCode(code),
        ...(review ? { action: "deliver", approved: true, fingerprint: review.fingerprint } : { action: "preview" }),
      }
      const response = await fetch("/api/kinnso", {
        method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000),
      })
      if (response.status === 401 || response.status === 403) {
        setCode("")
        return invalidate(t.denied)
      }
      if (response.status === 409) return invalidate(t.changed)
      if (response.status === 410 || response.status === 400) {
        setCode("")
        if (response.status === 410) return invalidate(unresolved ? "" : t.unusable)
        return invalidate(t.invalid)
      }
      if (response.status === 429) return setError(t.limit)
      if (!response.ok) throw new Error()
      const data = await response.json()
      if (review) {
        if (data.ok !== true) throw new Error()
        clear()
        setSent(true)
      } else {
        if (!data.destination || !data.snapshot || !data.fingerprint) throw new Error()
        // Use a relative timer, independent of the device clock. If Date is stripped,
        // bound the preview by the code lifetime. The server always rechecks on send.
        const serverTime = Date.parse(response.headers.get("date") ?? "")
        const remaining = Date.parse(data.destination.expiresAt) - serverTime
        const lifetime = 15 * 60 * 1000
        setReview({ ...data, remainingMs: Number.isFinite(remaining) ? Math.max(0, Math.min(remaining, lifetime)) : lifetime })
      }
    } catch {
      if (review) setUnresolved(review.fingerprint)
      else setError(t.unavailable)
    } finally {
      setBusy(false)
    }
  }

  return (
    <SectionCard className="mt-4 grid min-w-0 gap-4">
      <div className="integration-head">
        <span><LockKeyhole aria-hidden="true" /></span>
        <div><h2>{t.title}</h2><p>{t.intro}</p></div>
      </div>
      {sent ? (
        <div><p role="status">{t.sent}</p><Button variant="outline" className="mt-3" onClick={clear}>{t.again}</Button></div>
      ) : !options.locations.length ? <p>{t.noLocation}</p> : (
        <>
          <fieldset disabled={busy} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <div className="field-stack min-w-0">
              <Label htmlFor={id + "location"}>{t.location}</Label>
              <select id={id + "location"} className={selectStyle} value={locationId} onChange={e => {
                setLocation(e.target.value); setOffer(""); invalidate()
              }}>
                <option value="">{t.choose}</option>
                {options.locations.map(l => <option key={l.id} value={l.id}>{[l.name, l.address].filter(Boolean).join(" · ")}</option>)}
              </select>
            </div>
            {options.offersUnavailable && <p role="status" className="limitation-note">{t.offersUnavailable}</p>}
            {offers && (
              <div className="field-stack min-w-0">
                <Label htmlFor={id + "offer"}>{t.offer}</Label>
                <select id={id + "offer"} className={selectStyle} value={offerId} disabled={!locationId || !offers.length}
                  onChange={e => { setOffer(e.target.value); invalidate() }}>
                  <option value="">{t.none}</option>
                  {offers.map(o => <option key={o.id} value={o.id}>{o.title}</option>)}
                </select>
              </div>
            )}
            <div className="field-stack min-w-0">
              <Label htmlFor={id + "code"}>{t.code}</Label>
              <Input id={id + "code"} type="password" autoComplete="off" spellCheck={false} autoCapitalize="none"
                placeholder="ks1_…" value={code} onChange={e => { setCode(e.target.value.trim()); invalidate() }}
                aria-invalid={!!code && !valid} />
              {code && !valid && <small role="alert">{t.invalid}</small>}
            </div>
          </fieldset>
          {review && (
            <>
              <Preview locale={locale} review={review} />
              <label className="flex items-start gap-2 text-sm">
                <input className="mt-1 size-4 shrink-0" type="checkbox" disabled={busy} checked={approved}
                  onChange={e => setApproved(e.target.checked)} />
                {t.approval}
              </label>
            </>
          )}
          {(unresolved || error) && (
            <p role="alert" className="text-sm text-destructive">
              {unresolved && <span className="block">{t.uncertain} {review?.fingerprint === unresolved && t.retry}</span>}
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || !valid || !locationId || (!!review && !approved)} onClick={() => void submit()}>
              {busy ? t.waiting : review ? t.title : t.preview}
            </Button>
            {(code || locationId) && <Button type="button" variant="outline" disabled={busy} onClick={clear}>{t.cancel}</Button>}
          </div>
        </>
      )}
    </SectionCard>
  )
}
