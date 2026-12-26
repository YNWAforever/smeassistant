"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { reviewPilotCopy } from "@/lib/copy-review-pilot";
import type { Locale } from "@/lib/locale";
import { EXPECTED_ACTOR } from "@/lib/workspace/expected-actor";
import { formatDateTime } from "@/lib/workspace/format";

interface ReviewSummary { rating: number | null; date: string | null; excerpt: string }
interface Choice extends ReviewSummary { reference: string }

function Review({ item, locale, timezone }: { item: ReviewSummary; locale: Locale; timezone: string }) {
  const copy = reviewPilotCopy[locale];
  return <span>
    {item.rating !== null && <strong>{copy.score.replace("{rating}", String(item.rating))}</strong>}
    {item.rating !== null && item.date && " · "}
    {item.date && <time dateTime={item.date}>{formatDateTime(item.date, locale, timezone, "date")}</time>}
    {item.excerpt && <span> · {item.excerpt}</span>}
  </span>;
}

export function ReviewPilotDraft({ actionId, actorId, locale, branch, timezone, onSaved }: {
  actionId: string; actorId?: string; locale: Locale; branch: string; timezone: string; onSaved: (versionId: string) => void;
}) {
  const copy = reviewPilotCopy[locale];
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [selected, setSelected] = useState("");
  const [body, setBody] = useState(copy.thanks as string);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const prefix = `/api/actions/${encodeURIComponent(actionId)}`;
  const actorHeader: Record<string, string> = actorId ? { [EXPECTED_ACTOR]: actorId } : {};
  async function list() {
    if (busy) return;
    setBusy(true);
    setError("");
    setSelected("");
    try {
      const response = await fetch(`${prefix}/review-targets`, { cache: "no-store", headers: actorHeader });
      const result = await response.json() as { targets?: Choice[] };
      if (!response.ok || !Array.isArray(result.targets)) throw new Error("review_list_unavailable");
      setChoices(result.targets);
    } catch {
      setError(copy.failed);
      setChoices(null);
    } finally { setBusy(false); }
  }
  async function save() {
    if (busy || !selected || !body.trim()) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`${prefix}/versions`, {
        method: "POST", headers: { ...actorHeader, "content-type": "application/json" },
        body: JSON.stringify({ body, review_selection: selected }),
      });
      const result = await response.json() as { versionId?: string };
      if (response.ok && typeof result.versionId === "string") {
        setChoices(null);
        setSelected("");
        onSaved(result.versionId);
      } else if (response.status === 409) { setChoices(null); setError(copy.changed); }
      else setError(response.status === 422 ? copy.manual : copy.failed);
    } catch { setError(copy.failed); }
    finally { setBusy(false); }
  }
  return <section className="section-card field-stack">
    <Button type="button" variant="outline" disabled={busy} onClick={() => void list()}>{copy.draft}</Button>
    {choices && choices.length === 0 && <p role="status">{copy.empty}</p>}
    {choices && choices.length > 0 && <>
      <fieldset className="field-stack" disabled={busy}>
        <legend>{branch} · {copy.select}</legend>
        {choices.map(choice => <label key={choice.reference} className="consent-row">
          <input type="radio" name="bound-google-review" checked={selected === choice.reference}
            onChange={() => setSelected(choice.reference)} />
          <Review item={choice} locale={locale} timezone={timezone} />
        </label>)}
      </fieldset>
      {selected && <>
        <label>{copy.answer}<Textarea value={body} onChange={event => setBody(event.target.value)} maxLength={4096} /></label>
        <Button type="button" disabled={busy || !body.trim()} onClick={() => void save()}>{copy.save}</Button>
      </>}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function ReviewPilotApproval({ versionId, locale, branch, timezone }: {
  versionId: string; locale: Locale; branch: string; timezone: string;
}) {
  const [target, setTarget] = useState<ReviewSummary | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void fetch(`/api/versions/${encodeURIComponent(versionId)}/review-target`, { signal: abort.signal, cache: "no-store" })
      .then(async response => {
        const data = await response.json() as { target?: ReviewSummary };
        if (abort.signal.aborted) return;
        if (response.ok && data.target) setTarget(data.target);
        else setFailed(true);
      }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => abort.abort();
  }, [versionId]);
  return <div className="field-stack">
    <strong>{branch} · {reviewPilotCopy[locale].label}</strong>
    {target && <Review item={target} locale={locale} timezone={timezone} />}
    {failed && <p role="alert">{reviewPilotCopy[locale].changed}</p>}
  </div>;
}
