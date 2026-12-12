import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { AuthFrame } from "@/components/auth/auth-frame";
import { ErrorState } from "@/components/kinnso/states";
import { ConsentForm } from "@/components/mcp/consent-form";
import { listMemberships, requireUser } from "@/lib/auth";
import { normaliseLocale } from "@/lib/copy";
import { mcpCopy } from "@/lib/copy-mcp";
import { redirectWith, validateAuthorizeRequest } from "@/lib/mcp/authorize-request";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { mcpRepository } from "@/lib/repositories/mcp";
import { workspaceReadRepository } from "@/lib/repositories/workspace-read";

import { firstParam } from "../_params";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { robots: { index: false, follow: false } };

const FORWARDED = ["client_id", "redirect_uri", "state", "code_challenge", "code_challenge_method", "resource", "response_type", "scope"] as const;

export default async function ConnectAiPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!mcpServerEnabled()) notFound();
  const locale = normaliseLocale((await params).locale);
  const query = await searchParams;
  const t = mcpCopy[locale].consent;

  const client = await mcpRepository().getClient(firstParam(query.client_id) ?? "");
  const check = validateAuthorizeRequest(query, client);
  // An unknown client or unregistered redirect_uri is never redirected to: show the error state instead.
  if (!client || (!check.ok && !check.redirectable)) {
    return <AuthFrame locale={locale}><main id="main-content"><ErrorState locale={locale} level={1} body={`${t.errorTitle}. ${t.errorBody}`} /></main></AuthFrame>;
  }
  if (!check.ok) redirect(redirectWith(check.redirectUri, { error: check.error, state: check.state }));

  const search = new URLSearchParams();
  for (const key of FORWARDED) {
    const value = firstParam(query[key]);
    if (value !== undefined) search.set(key, value);
  }
  const user = await requireUser(locale, `/${locale}/connect-ai?${search.toString()}`);
  const memberships = await listMemberships(user.id);
  const rows = memberships.length ? await workspaceReadRepository().workspaces(memberships.map((m) => m.workspaceId)) : [];
  const names = new Map(rows.map((r) => [r.id, r.business_name]));
  const workspaces = memberships.map((m) => ({ id: m.workspaceId, name: names.get(m.workspaceId) ?? m.workspaceSlug }));

  const fields: Record<string, string> = {};
  for (const key of FORWARDED) {
    const value = firstParam(query[key]);
    if (value !== undefined) fields[key] = value;
  }
  return (
    <AuthFrame locale={locale}>
      <main id="main-content">
        <ConsentForm locale={locale} clientName={client.clientName} workspaces={workspaces} fields={fields} />
      </main>
    </AuthFrame>
  );
}
