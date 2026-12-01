import Link from "next/link"
import { useEffect, useRef } from "react"
import { AlertTriangle, Check, CheckCircle2, CircleAlert, FileImage, LoaderCircle, RefreshCw, Save, ShieldAlert, ShieldCheck, Tag, WandSparkles } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { AskKinnsoLink } from "@/components/kinnso/ask-kinnso-link"
import { FactType, SectionCard } from "@/components/product-ui"
import { copy } from "@/lib/copy"
import { resolveText } from "@/lib/domain"
import { t } from "@/lib/i18n"
import { fill } from "@/lib/copy-ui"
import { runErrorLabel } from "@/lib/assistant/draft-failure"
import { formatOfferDate } from "@/lib/workspace/offer-format"
import { effortLabel, formatDateTime, stateLabel, withLocation } from "@/lib/workspace/format"
import { originLabel } from "@/components/workspace/action-detail/helpers"
import { guardrailText } from "@/lib/workspace/guardrail-text"
import { DraftInputs } from "@/components/workspace/action-detail/draft-inputs"
import { editorStep } from "./owner-steps"
import type { ActionEditor } from "@/components/workspace/action-detail/use-action-editor"

/** The draft card: source context, inputs, the editor with its guardrail check, and the owner's applied assertion. */
export function DraftEditorCard({ ed }: { ed: ActionEditor }) {
  const {
    ac, action, activeTab, altText, base, businessContext, busy, canEdit, canGenerate, captionFocusRef, changingCaptionPhoto,
    checklistCopy, checklistSteps, comparing, comparisonTriggerRef, conflict, content, dirty, draftTextFocusRef, editingVersionId, generate, guardrailBadge,
    guardrailFlags, lastRunError, loadLatest, locale, location, needsRunReconciliation, offer, offersCopy,
    pendingSelect, resolveConflict, router, saveBeforeGenerationMessage, saveDraft, savedCaptionSource, saveState,
    selectedVersion, setAltText, setContent, showInputForm, social, timezone, verified, verifiedOn, versionId, versionName,
    versions, workspaceSlug
  } = ed
  const draftField = useRef<HTMLTextAreaElement>(null)
  const reloadDraftButton = useRef<HTMLButtonElement>(null)
  const comparisonField = useRef<HTMLTextAreaElement>(null)
  const selectedVersionId = selectedVersion?.id
  const comparisonVersion = comparing && versions[0]?.id !== versionId ? versions[0] : undefined
  const comparisonVersionId = comparisonVersion?.id
  const savedMatchesEdits = saveState === "unconfirmed" && comparisonVersion?.body === content && (comparisonVersion.alt_text ?? "") === altText
  useEffect(() => {
    const request = captionFocusRef.current
    const field = draftField.current
    if (busy || showInputForm || !field || request?.target !== "draft" || request.versionId !== selectedVersionId) return
    captionFocusRef.current = null
    const { activeElement, body } = field.ownerDocument
    if (activeElement === body || request.form.contains(activeElement)) {
      field.scrollIntoView({ block: "center" })
      field.focus({ preventScroll: true })
    }
  }, [busy, captionFocusRef, selectedVersionId, showInputForm])
  useEffect(() => {
    const request = captionFocusRef.current
    const button = reloadDraftButton.current
    if (busy || !needsRunReconciliation || !button || request?.target !== "reconcile") return
    captionFocusRef.current = null
    const { activeElement, body } = button.ownerDocument
    if (activeElement === body || request.form.contains(activeElement)) {
      button.scrollIntoView?.({ block: "center" })
      button.focus({ preventScroll: true })
    }
  }, [busy, captionFocusRef, needsRunReconciliation])
  useEffect(() => {
    const request = draftTextFocusRef.current
    const field = draftField.current
    if (activeTab !== "draft" || !canEdit || !field || !request || request.versionId !== selectedVersionId) return
    draftTextFocusRef.current = null
    const { activeElement, body } = field.ownerDocument
    if (activeElement === body || activeElement === request.trigger) {
      field.scrollIntoView?.({ block: "center" })
      field.focus({ preventScroll: true })
    }
  }, [activeTab, canEdit, draftTextFocusRef, editingVersionId, selectedVersionId])
  useEffect(() => {
    const field = comparisonField.current
    const trigger = comparisonTriggerRef.current
    if (activeTab !== "draft" || !comparisonVersionId || !field || !trigger) return
    comparisonTriggerRef.current = null
    const { activeElement, body } = field.ownerDocument
    if (activeElement === body || activeElement === trigger) {
      field.scrollIntoView?.({ block: "center" })
      field.focus({ preventScroll: true })
    }
  }, [activeTab, comparisonTriggerRef, comparisonVersionId])

  const step = editorStep(ed)
  const captionPhoto = social ? selectedVersion?.captionPhoto : null
  const assetLibrary = withLocation(`${base}/business/assets`, action.location.slug)
  const captionAssetHref = captionPhoto?.id ? `${assetLibrary}#asset-${captionPhoto.id}` : assetLibrary
  // Once there is a draft, the text comes first and the background folds below it;
  // before the first draft the background explains what Kinnso will write from.
  const draftFirst = selectedVersion != null && !checklistSteps
  const context = <>
      <details className="owner-disclosure"><summary>{copy[locale].ownerFocus.panels.finding}</summary><div className="original-context"><FactType type={action.evidence.factType} /><div><strong>{ac.editor.sourceFinding}</strong><p>{resolveText(action.evidence.detail, locale)}</p><small>{formatDateTime(action.evidence.observedAt, locale, timezone)} · {ac.editor.sourcePreserved}</small></div></div></details>
      {/* P2.3 item 17: what the NEXT draft will be grounded in, shown
          before generation -- not only the guardrail badge that judges
          a draft after the fact. Collapsed by default to stay compact. */}
      {/* A checklist is done in Google, not written here, so what a draft would use does not apply. */}
      {!checklistSteps && businessContext.length > 0 && (
        <details className="brand-check-panel">
          <summary><strong>{ac.editor.businessDetails}</strong> <span>{ac.editor.businessDetailsHint}</span></summary>
          <dl className="asset-meta">
            {businessContext.map((row) => (
              <div key={row.key}>
                <dt>{resolveText(row.label, locale)}</dt>
                <dd>{resolveText(row.value, locale)} <small>({resolveText(row.origin, locale)})</small></dd>
              </div>
            ))}
          </dl>
          <p className="limitation-note"><Link href={`${base}/business/profile`}>{ac.editor.editInBrand}</Link></p>
        </details>
      )}
  </>
  return (
    <SectionCard className="draft-editor-card">
      <div className="section-card-heading"><div><h2>{checklistSteps ? checklistCopy.heading : step === 0 ? ac.ownerSteps.edit : step === 1 ? ac.ownerSteps.confirm : ac.ownerSteps.send}</h2></div><details><summary>{copy[locale].ownerFocus.panels.version}</summary><Badge variant="outline">{checklistSteps ? stateLabel(action.actionState, locale) : versionName}</Badge>{!checklistSteps && selectedVersion && <Badge variant="outline">{originLabel(selectedVersion.origin, locale)}</Badge>}</details></div>
      {captionPhoto && (
        <div className="asset-reference">
          <span><FileImage aria-hidden="true" /></span>
          <div>
            <strong>{captionPhoto.filename ?? ac.editor.captionPhotoUnavailable}</strong>
            {captionPhoto.filename && <small>{captionPhoto.inherited ? ac.editor.inheritedCaptionPhoto : ac.editor.captionPhoto}</small>}
            {captionPhoto.rightsStatus !== "approved" && <small>{ac.editor.captionPhotoRightsWarning}</small>}
          </div>
          {captionPhoto.rightsStatus && <Badge variant="outline">{ac.editor.captionPhotoRights[captionPhoto.rightsStatus]}</Badge>}
        </div>
      )}
      {captionPhoto && captionPhoto.rightsStatus !== "approved" && !changingCaptionPhoto && (
        <div className="draft-editor-actions">
          <Button asChild variant="outline"><Link href={captionAssetHref}>{ac.editor.goToAssets}</Link></Button>
          {ed.canAssert && selectedVersion && selectedVersion.id === versions[0]?.id && (
            <Button variant="outline" disabled={!canGenerate} onClick={ed.openCaptionInputs}>{ac.editor.changeCaptionPhoto}</Button>
          )}
        </div>
      )}
      {offer && (
        <div className="brand-check-panel" data-testid="offer-card">
          <div className="brand-check-head">
            <Tag />
            <div><strong>{offersCopy.card.heading}</strong><span>{offer.title}</span></div>
            <Badge variant="outline">{offer.expired ? offersCopy.status.expired : offersCopy.status[offer.status]}</Badge>
          </div>
          <dl className="asset-meta">
            <div><dt>{offersCopy.meta.price}</dt><dd>{offer.priceText ?? offersCopy.meta.noPrice}</dd></div>
            <div><dt>{offersCopy.meta.valid}</dt><dd>{offersCopy.meta.range.replace("{from}", formatOfferDate(offer.validFrom, locale)).replace("{until}", formatOfferDate(offer.validUntil, locale))}</dd></div>
            <div><dt>{offersCopy.meta.revision}</dt><dd>{offer.revision}</dd></div>
          </dl>
        </div>
      )}
      {!draftFirst && context}
      {checklistSteps && (
        <div className="brand-check-panel">
          <div className="brand-check-head"><Check /><div><strong>{checklistSteps.where}</strong></div><Badge variant="outline">{effortLabel(action.effortMinutes, locale)}</Badge></div>
          <ol className="evidence-list">{checklistSteps.steps.map((step) => <li key={step}><CheckCircle2 /> <span>{step}</span></li>)}</ol>
          <p className="limitation-note"><AlertTriangle /> {checklistCopy.note}</p>
        </div>
      )}
      {step === 0 && <DraftInputs ed={ed} />}
      {!checklistSteps && (<>
      <div className="field-stack"><Label htmlFor="draft-content">{social ? ac.editor.caption : ac.editor.draft}</Label><Textarea ref={draftField} id="draft-content" value={content} onChange={(event) => setContent(event.target.value)} readOnly={step !== 0 || changingCaptionPhoto} rows={social ? 8 : 7} disabled={step === 0 && !canEdit} placeholder={selectedVersion ? undefined : ac.editor.placeholder} /><div className="field-helper-row"><span>{content.length} {ac.editor.characters}</span><span>{selectedVersion ? formatDateTime(selectedVersion.created_at, locale, timezone) : ""}</span></div></div>
      {draftFirst && context}
      {step !== 0 && altText && <details><summary>{copy[locale].ownerFocus.panels.altText}</summary><p>{ac.editor.altText}: {altText}</p></details>}
      {step === 0 && !changingCaptionPhoto && (social || altText) && <div className="field-stack"><Label htmlFor="alt-text">{ac.editor.altText}</Label><Textarea id="alt-text" value={altText} onChange={(event) => setAltText(event.target.value)} rows={3} disabled={!canEdit} /><small>{ac.editor.altTextNote}</small></div>}
      {/* The agents compute guardrail violations and artifacts.ts
          persists them into meta.warnings, but nothing ever read them
          back: this panel showed a hard-coded "1 reminder" on every
          draft, so a prohibited brand term or a compensation promise
          looked exactly like a clean one to the person approving it. */}
      <details className="owner-disclosure"><summary>{copy[locale].ownerFocus.panels.brandCheck}</summary><div className="brand-check-panel"><div className="brand-check-head"><ShieldCheck /><div><strong>{ac.editor.guardrailTitle}</strong><span>{ac.editor.guardrailSubtitle}</span></div><Badge variant="outline">{guardrailBadge}</Badge></div>
        {guardrailFlags.length > 0
          ? <ul className="evidence-list">{guardrailFlags.map((flag, index) => <li key={`${flag.code}-${index}`}><AlertTriangle /> <span>{guardrailText(flag, locale)}</span></li>)}</ul>
          : <p><ShieldCheck /> {selectedVersion?.checked
              ? ac.editor.checkedClean
              : ac.editor.notAgentChecked}</p>}
        {(selectedVersion?.agentNotes ?? []).map((note) => <p key={note} className="limitation-note"><AlertTriangle /> {note}</p>)}
        <p className="limitation-note">{ac.editor.noInventedFacts}</p></div></details>
      {savedCaptionSource && !showInputForm && !selectedVersion && (<>
        <div className="asset-reference" data-testid="saved-caption-source">
          <span><FileImage aria-hidden="true" /></span>
          <div>
            <strong>{ac.editor.savedCaptionSource}</strong>
            {savedCaptionSource.kind === "text_only" ? <small>{ac.editor.textOnly}</small> : (
              <>
                <Link href={`${assetLibrary}#asset-${encodeURIComponent(savedCaptionSource.id)}`}>{savedCaptionSource.filename}</Link>
                {savedCaptionSource.description && <small>{ac.editor.altTextPrefix}{savedCaptionSource.description}</small>}
              </>
            )}
          </div>
          {savedCaptionSource.kind === "photo" && <Badge variant="outline">{ac.editor.captionPhotoRights.approved}</Badge>}
        </div>
        <div className="draft-editor-actions">
          <Button variant="outline" disabled={!canGenerate} onClick={ed.openCaptionInputs}>{ac.editor.editCaptionInputs}</Button>
        </div>
      </>)}
      {needsRunReconciliation && <div className="conflict-state" role="alert">
        <CircleAlert /><div><strong>{ac.editor.reconcileTitle}</strong><p id="draft-run-reconcile">{ac.editor.reconcileBody}</p>
          <Button ref={reloadDraftButton} variant="outline" aria-describedby="draft-run-reconcile" onClick={() => window.location.reload()}>{ac.editor.reconcileReload}</Button>
        </div>
      </div>}
      {lastRunError && <p className="limitation-note" role="alert"><CircleAlert /> {ac.editor.lastRunFailed}{runErrorLabel(locale, lastRunError)}</p>}
      {pendingSelect && <div className="draft-editor-actions" role="status"><span>{t(locale, "editor.waitingForVersion")}</span><Button variant="outline" onClick={() => router.refresh()}>{t(locale, "editor.retryVersion")}</Button></div>}
      {step === 0 && !changingCaptionPhoto && <>{ed.effectiveRole === "viewer" ? <Button disabled>{copy[locale].shell.access.askOwnerAction}</Button> : <div className="draft-editor-actions"><AskKinnsoLink locale={locale} workspaceSlug={workspaceSlug} location={location} actionId={action.id} versionId={selectedVersion?.id} ask="revise_action" label={ac.editor.reviseWithOperator} disabled={!canEdit || dirty} /><Button variant="outline" onClick={() => void generate()} disabled={!canGenerate || showInputForm}>{busy === "run" ? <LoaderCircle className="animate-spin" /> : <WandSparkles />} {selectedVersion ? ac.editor.regenerate : ac.editor.generate}</Button><Button onClick={event => void saveDraft(event.currentTarget)} disabled={!dirty || (!canEdit && busy !== "save")}
          aria-disabled={busy === "save" || undefined} className="aria-disabled:pointer-events-none aria-disabled:opacity-50">{busy === "save" ? <LoaderCircle className="animate-spin" /> : <Save />} {ac.editor.saveManual}</Button></div>}
      {selectedVersion && ed.editingVersionId === selectedVersion.id && <Button variant="ghost" disabled={dirty || !canEdit} onClick={() => ed.setEditingVersionId(null)}>{locale === "zh-HK" ? "睇返儲存嗰版" : "Review saved text"}</Button>}
      <p role="status" aria-live="polite">{busy === "save" ? ac.editor.saving : pendingSelect ? t(locale, "editor.waitingForVersion") : saveState === "unconfirmed" ? ac.editor.saveUnconfirmed : saveState === "failed" ? ac.editor.saveFailed : dirty ? ac.editor.unsaved : selectedVersion ? fill(ac.editor.saved, { version: versionName }) : ac.editor.noSavedDraft}</p>
      {saveState === "unconfirmed" && !conflict && <Button variant="outline" size="sm" onClick={event => loadLatest(event.currentTarget)}><RefreshCw /> {ac.editor.loadLatest}</Button>}
      {comparing && <section className="field-stack" aria-label={ac.editor.compareAria}>
        {comparisonVersion ? <>
          <Label htmlFor="latest-saved-draft">{ac.editor.latestSaved}</Label>
          <Textarea ref={comparisonField} id="latest-saved-draft" value={comparisonVersion.body} readOnly rows={7} />
          {comparisonVersion.alt_text && <p>{ac.editor.altTextPrefix}{comparisonVersion.alt_text}</p>}
          {savedMatchesEdits ? <Button onClick={event => resolveConflict(false, event.currentTarget)}>{fill(ac.editor.useMatchingVersion, { version: ed.versionLabel(comparisonVersion.version_no) })}</Button> : <>
            <p>{ac.editor.compareHelp}</p>
            <div className="draft-editor-actions">
              <Button onClick={event => resolveConflict(true, event.currentTarget)}>{fill(ac.editor.keepEdits, { n: comparisonVersion.version_no })}</Button>
              <Button variant="outline" onClick={event => resolveConflict(false, event.currentTarget)}>{ac.editor.discardEdits}</Button>
            </div>
          </>}
        </> : <p role="status">{saveState === "unconfirmed" ? ac.editor.checkingSavedDraft : ac.editor.waitingLatest}</p>}
      </section>}
      {dirty && <p className="limitation-note">{saveBeforeGenerationMessage}</p>}
      {conflict && <div className="conflict-state" role="alert"><ShieldAlert /><div><strong>{ac.editor.conflictTitle}</strong><p>{ac.editor.conflictBody}</p><Button size="sm" onClick={event => loadLatest(event.currentTarget)}><RefreshCw /> {ac.editor.loadLatest}</Button></div></div>}
      </>}
      </>)}
      {/* The assertion control, offered for checklist and drafted
          actions alike. Before: an offer to record what the owner tells
          us. After: the date they said it, and that nobody verified it. */}
      {/* Visibility is role-and-scope only, deliberately not `canEdit`:
          that also carries hydration and busy state, so gating the
          markup on it would make the control vanish server-side and
          mid-request. A viewer has nothing to assert, so they get no
          control at all rather than a disabled one. */}
      {!checklistSteps && <details className="owner-disclosure"><summary>{copy[locale].ownerFocus.panels.applied}</summary>
        <AppliedAssertion ed={ed} />
      </details>}
      {checklistSteps && (ed.effectiveRole === "viewer" ? <Button disabled>{copy[locale].shell.access.askOwnerAction}</Button> : <AppliedAssertion ed={ed} />)}
      {verified && <p className="limitation-note">{t(locale, "verified.confirmedOn", { date: verifiedOn })}</p>}
    </SectionCard>
  )
}

function AppliedAssertion({ ed }: { ed: ActionEditor }) {
  const { canAssert, applied, appliedOn, locale, canEdit, retractApplied, markApplied, busy } = ed
  return <>
      {!canAssert ? null : applied ? (
        <div className="approved-state">
          <CheckCircle2 />
          <div>
            <strong>{t(locale, "applied.assertedOn", { date: appliedOn })}</strong>
            <span>{t(locale, "applied.retractHint")}</span>
          </div>
          <Button variant="outline" size="sm" onClick={() => void retractApplied()} disabled={!canEdit}>{busy === "applied" ? <LoaderCircle className="animate-spin" /> : <RefreshCw />} {t(locale, "applied.retract")}</Button>
        </div>
      ) : (
        <div className="draft-editor-actions">
          <Button onClick={() => void markApplied()} disabled={!canEdit}>{busy === "applied" ? <LoaderCircle className="animate-spin" /> : <CheckCircle2 />} {locale === "zh-HK" ? "我做完" : t(locale, "applied.markButton")}</Button>
          <p className="limitation-note">{t(locale, "applied.markHint")}</p>
        </div>
      )}
    </>
}
