"use client"

import { MapPin, ShieldCheck } from "lucide-react"
import Link from "next/link"
import { useId, useRef, useEffect, useState } from "react"

import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { studioCampaignCopy } from "@/lib/copy-studio-campaign"
import { copy } from "@/lib/copy"
import type { StudioCampaignInputs, StudioCampaignOffer } from "@/lib/studio/campaign"
import { formatStudioCopy } from "@/lib/studio/copy"
import type { CampaignBrief, CampaignCommand } from "@/lib/studio/types"
import { withLocation } from "@/lib/workspace/format"
import { formatOfferDate } from "@/lib/workspace/offer-format"
import { useStudioDraft, type DraftSlot } from "./draft-session"

export type StudioCampaignSelection = {
  offer: StudioCampaignOffer
  channel: CampaignCommand["channel"]
  voice: NonNullable<CampaignCommand["voice"]>
  brief: CampaignBrief
}

export type StudioCampaignBriefProps = {
  slot: DraftSlot
  workspaceSlug: string
  locationName: string
  campaign: StudioCampaignInputs
  resume?: CampaignCommand
  disabled?: boolean
  onSwitchScope: () => void
  onPlanInChat: (message: string) => void
  onPrepare?: (selection: StudioCampaignSelection) => void
  onCancel?: () => void
  notice?: string
  blocked?: "paused" | "unconfigured"
  focusOnOpen?: boolean
}

const fields = ["goal", "audience", "bookingInstruction"] as const
const channels = ["instagram", "google"] as const
const voices = ["warm", "professional", "playful", "direct"] as const

export function StudioCampaignBrief({
  slot, workspaceSlug, locationName, campaign, resume, disabled, onSwitchScope, onPlanInChat, onPrepare, onCancel, blocked, notice, focusOnOpen,
}: StudioCampaignBriefProps) {
  const id = useId()
  const heading = useRef<HTMLHeadingElement>(null)
  const focusHeading = !!onCancel || focusOnOpen
  useEffect(() => {
    if (focusHeading) heading.current?.focus()
  }, [focusHeading])
  const [composing, setComposing] = useState(false)
  const { session, draft } = useStudioDraft(slot)
  const { locale } = slot
  const t = studioCampaignCopy[locale]
  const offerCopy = copy[locale].workspace.offers
  const { offers, locationSlug, status } = campaign
  const aiStatus = blocked ?? campaign.aiStatus
  const actions = `/${locale}/owner/${workspaceSlug}/actions`
  // Persisted request IDs are UUIDs. An unsent brief has a separate key even
  // after the new-draft slot is bound to a conversation.
  const requestKey = resume?.requestId ?? "new"
  const saved = draft.brief?.get(requestKey)
  const offerId = resume?.offerId ?? saved?.offerId ?? (offers.length === 1 ? offers[0].id : undefined)
  const revision = resume?.expectedOfferRevision ?? saved?.revision
  const offer = offers.find(row => row.id === offerId && (revision === undefined || String(row.revision) === String(revision)))
  const stale = !!offerId && !offer
  const channel = resume?.channel ?? channels.find(value => value === saved?.channel)
  const voice = campaign.voice ?? voices.find(value => value === (saved?.voice ?? resume?.voice))
  const value = (name: keyof CampaignBrief) => saved?.[name] ?? resume?.brief[name] ?? ""
  const invalid = (name: keyof CampaignBrief) => value(name).trim().length > 240 || value(name).includes("\0")
  const goal = value("goal").trim()
  const audience = value("audience").trim()
  const bookingInstruction = value("bookingInstruction").trim()

  function update(patch: Record<string, string>) {
    // Pin the chosen revision with the first edit, including a single auto-selected offer.
    const brief = new Map(session.read(slot).brief)
    brief.set(requestKey, {
      ...brief.get(requestKey),
      ...(offer && { offerId: offer.id, revision: String(offer.revision) }),
      ...patch,
    })
    session.update(slot, { brief })
  }

  const selection: StudioCampaignSelection | null = offer && channel && voice && goal && !fields.some(invalid)
    ? { offer, channel, voice, brief: { goal, ...(audience && { audience }), ...(bookingInstruction && { bookingInstruction }) } }
    : null
  const canPrepare = !disabled && !composing && aiStatus === "ready" && !!selection && !!onPrepare
  const offersLink = <Link prefetch={false} href={withLocation(`${actions}/new?mode=offer`, locationSlug)}>{t.openOffers}</Link>

  return (
    <section className="studio-campaign" aria-labelledby={id}
      onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}>
      <header className="studio-campaign-row">
        <h2 id={id} ref={heading} tabIndex={-1}>{t.title}</h2>
        <div className="studio-campaign-scope">
          <MapPin aria-hidden="true" />
          <span>{locationSlug === "all" ? t.all : locationName}</span>
          {onCancel && <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t.cancel}</Button>}
          {campaign.otherScopes && <Button type="button" size="sm" variant="link" disabled={disabled} onClick={onSwitchScope}>{t.switchScope}</Button>}
        </div>
      </header>
      {status !== "ready" ? (
        <>
          <p role="status">{t[status]}</p>
          <div className="studio-campaign-row">
            <Button asChild>{offersLink}</Button>
            <Button type="button" variant="outline" disabled={disabled} onClick={() => onPlanInChat(t.question)}>{t.plan}</Button>
          </div>
        </>
      ) : (
        <>
          <div className="studio-campaign-facts">
            <div className="studio-campaign-row">
              <Label htmlFor={`${id}-offer`}>{t.offer}</Label>
              {offersLink}
            </div>
            {!resume && (offers.length > 1 || stale) && (
              <select id={`${id}-offer`} value={offer?.id ?? ""} disabled={disabled}
                onChange={event => {
                  const next = offers.find(row => row.id === event.target.value)
                  if (next) update({ offerId: next.id, revision: String(next.revision) })
                }}>
                <option disabled value="">{t.choose}</option>
                {offers.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
              </select>
            )}
            {campaign.offerCount > offers.length &&
              <p>{formatStudioCopy(t.capped, { count: campaign.offerCount, shown: offers.length })}</p>}
            {stale && <p role="alert">{t.changed}</p>}
            {offer && (
              <>
                <div className="studio-campaign-row">
                  {(offers.length === 1 || resume) && <strong dir="auto">{offer.title}</strong>}
                </div>
                <dl className="studio-campaign-fact-list">
                  <div>
                    <dt>{offerCopy.meta.price}</dt>
                    <dd>{offer.price ?? offerCopy.meta.noPrice}</dd>
                  </div>
                  <div>
                    <dt>{offerCopy.meta.valid}</dt>
                    <dd>{formatOfferDate(offer.validFrom, locale)} – {formatOfferDate(offer.validUntil, locale)}</dd>
                  </div>
                  <div>
                    <dt>{offerCopy.fields.details}</dt>
                    <dd dir="auto">{offer.details.trim() ? offer.details : t.factsNotRecorded}</dd>
                  </div>
                  <div>
                    <dt>{offerCopy.meta.terms}</dt>
                    <dd dir="auto">{offer.terms.trim() ? offer.terms : t.factsNotRecorded}</dd>
                  </div>
                </dl>
                {offer.canEdit && (
                  <Link prefetch={false} href={withLocation(
                    `${actions}/new?mode=offer&editOffer=${encodeURIComponent(offer.id)}&fromStudio=1${
                      slot.conversationId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(slot.conversationId)
                        ? `&chat=${encodeURIComponent(slot.conversationId)}` : ""
                    }`,
                    locationSlug,
                  )}>{t.editOffer}</Link>
                )}
              </>
            )}
          </div>
          <div className="studio-campaign-choices">
            <fieldset disabled={disabled || !!resume}>
              <legend>{t.channel}</legend>
              <div className="studio-campaign-channels">
                {channels.map(choice => (
                  <label key={choice}>
                    <input type="radio" name={`${id}-channel`} value={choice} checked={channel === choice}
                      onChange={() => update({ channel: choice })} />
                    {t[choice]}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="studio-campaign-field">
              {campaign.voice ? (
                <><span>{t.voice}</span><strong>{t.voices[campaign.voice]}</strong></>
              ) : (
                <>
                  <Label htmlFor={`${id}-voice`}>{t.voice}</Label>
                  <select id={`${id}-voice`} value={voice ?? ""} disabled={disabled}
                    onChange={event => update({ voice: event.target.value })}>
                    <option disabled value="">{t.chooseVoice}</option>
                    {voices.map(choice => <option key={choice} value={choice}>{t.voices[choice]}</option>)}
                  </select>
                </>
              )}
            </div>
          </div>
          <div className="studio-campaign-fields">
            {fields.map(name => {
              const field = `${id}-${name}`
              return (
                <div className="studio-campaign-field" key={name}>
                  <Label htmlFor={field}>{t[name]}</Label>
                  <Textarea id={field} rows={1} dir="auto" required={name === "goal"} value={value(name)} disabled={disabled}
                    autoComplete="off" onChange={event => update({ [name]: event.target.value })}
                    aria-invalid={invalid(name)} aria-describedby={invalid(name) ? `${field}-error` : undefined} />
                  {invalid(name) && <p id={`${field}-error`} role="alert">{t.tooLong}</p>}
                </div>
              )
            })}
          </div>
          <p className="studio-boundary"><ShieldCheck aria-hidden="true" /><span>{t.usage} {t.review}</span></p>
          {notice && <p role="alert">{notice}</p>}
          <Button type="button" className="studio-campaign-prepare" disabled={!canPrepare}
            onClick={() => { if (canPrepare && selection) onPrepare?.(selection) }}>{t.prepare}</Button>
        </>
      )}
      {aiStatus !== "ready" && <p role="status">{t[aiStatus]} <Link href={withLocation(actions, locationSlug)}>{t.tasks}</Link></p>}
    </section>
  )
}
