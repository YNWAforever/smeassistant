"use client";

import { useState } from "react";

import type { PrototypeLocale } from "@/lib/copy";
import { mcpCopy } from "@/lib/copy-mcp";

export type ConsentWorkspace = { id: string; name: string };

/** Consent form. Posts form-encoded to the authorize route, which re-validates every field. */
export function ConsentForm({
  locale,
  clientName,
  workspaces,
  fields,
}: {
  locale: PrototypeLocale;
  clientName: string;
  workspaces: ConsentWorkspace[];
  /** The validated authorize query fields, passed through unchanged. */
  fields: Record<string, string>;
}) {
  const t = mcpCopy[locale].consent;
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? "");
  const hasWorkspace = workspaces.length > 0;
  return (
    <form method="post" action="/api/mcp/oauth/authorize" className="mcp-consent">
      <h1>{t.title}</h1>
      <p>{t.lead.replace("{client}", clientName)}</p>
      <p className="mcp-consent-note">{t.unverified}</p>
      {hasWorkspace ? (
        <>
          <label htmlFor="mcp-workspace">{t.workspaceLabel}</label>
          <select id="mcp-workspace" name="workspace_id" value={workspaceId} onChange={(e) => setWorkspaceId(e.target.value)}>
            {workspaces.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </select>
          <h2>{t.canReadTitle}</h2>
          <ul>{t.canRead.map((line) => <li key={line}>{line}</li>)}</ul>
          <h2>{t.neverTitle}</h2>
          <ul>{t.never.map((line) => <li key={line}>{line}</li>)}</ul>
          <p>{t.thirdParty}</p>
        </>
      ) : (
        <p role="status">{t.noWorkspace}</p>
      )}
      {Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
      <input type="hidden" name="locale" value={locale} />
      <div className="mcp-consent-actions">
        {hasWorkspace && <button className="mcp-consent-allow" type="submit" name="decision" value="allow">{t.allow}</button>}
        <button className="mcp-consent-cancel" type="submit" name="decision" value="cancel" formNoValidate>{t.cancel}</button>
      </div>
    </form>
  );
}
