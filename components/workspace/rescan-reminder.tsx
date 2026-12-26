"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { PrototypeLocale } from "@/lib/copy";
import { rescanReminderCopy } from "@/lib/copy-rescan-reminder";
import { EXPECTED_ACTOR } from "@/lib/workspace/expected-actor";

interface ReminderState {
  ok: true;
  enabled: boolean;
  revision: number;
  nextDueAt: string | null;
}

function isReminder(value: unknown): value is ReminderState {
  if (!value || typeof value !== "object") return false;
  const state = value as ReminderState;
  return state.ok === true && typeof state.enabled === "boolean" &&
    Number.isSafeInteger(state.revision) && state.revision >= 0 &&
    (state.nextDueAt === null || (typeof state.nextDueAt === "string" && Number.isFinite(Date.parse(state.nextDueAt))));
}

export function RescanReminder({ locale, workspaceId, locationId, actorId, timezone, allowed }: {
  locale: PrototypeLocale;
  workspaceId: string;
  locationId: string;
  actorId?: string;
  timezone: string;
  allowed: boolean;
}) {
  const [state, setState] = useState<ReminderState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = rescanReminderCopy[locale];
  const url = `/api/workspaces/${encodeURIComponent(workspaceId)}/rescan-reminder?locationId=${encodeURIComponent(locationId)}`;

  useEffect(() => {
    const controller = new AbortController();
    if (allowed) void fetch(url, { signal: controller.signal, cache: "no-store",
      headers: actorId ? { [EXPECTED_ACTOR]: actorId } : undefined }).then(async response => {
      const result: unknown = await response.json();
      if (controller.signal.aborted) return;
      if (response.ok && isReminder(result)) setState(result);
      else setError(result && typeof result === "object" && "error" in result && typeof result.error === "string" ? result.error : "failed");
    }).catch(() => { if (!controller.signal.aborted) setError("failed"); });
    return () => controller.abort();
  }, [url, allowed, actorId]);

  if (!allowed) return null;
  async function toggle() {
    if (!state || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method: "PUT", headers: { "Content-Type": "application/json", ...(actorId ? { [EXPECTED_ACTOR]: actorId } : {}) },
        body: JSON.stringify({ locationId, enabled: !state.enabled, expectedRevision: state.revision }),
      });
      const result: unknown = await response.json();
      if (response.ok && isReminder(result)) setState(result);
      else {
        setState(null);
        setError(result && typeof result === "object" && "error" in result && typeof result.error === "string" ? result.error : "failed");
      }
    } catch {
      setState(null);
      setError("failed");
    } finally {
      setBusy(false);
    }
  }
  const message = error && error in text ? text[error as keyof typeof text] : text.failed;
  return <section className="rescan-reminder" aria-label={text.enable}>
    {state && <Button type="button" variant="outline" disabled={busy} onClick={() => void toggle()}>
      {state.enabled ? text.pause : text.enable}
    </Button>}
    {state?.enabled && state.nextDueAt && <p role="status">
      {text.due.replace("{date}", new Intl.DateTimeFormat(locale, { timeZone: timezone, dateStyle: "medium" }).format(new Date(state.nextDueAt)))}
    </p>}
    {state && <p className="limitation-note">{text.manual}</p>}
    {error && <p role="alert">{message}</p>}
  </section>;
}
