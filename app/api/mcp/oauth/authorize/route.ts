import { NextResponse } from "next/server";

import { getUser, listMemberships } from "@/lib/auth";
import { redirectWith, validateAuthorizeRequest } from "@/lib/mcp/authorize-request";
import { mcpServerEnabled } from "@/lib/mcp/flag";
import { notFound, noStore } from "@/lib/mcp/http";
import { endConnectionAudited, issueCode } from "@/lib/mcp/oauth";
import { mcpAppOrigin } from "@/lib/mcp/origin";
import { mcpRepository, type McpLocale } from "@/lib/repositories/mcp";
import { ipHashFor, recordNeonEvent, recordNeonEventOrThrow } from "@/lib/workspace/audit";

export const runtime = "nodejs";

const LOCALES: readonly McpLocale[] = ["en", "zh-HK", "zh-TW"];

const reply = (status: number, error: string) => NextResponse.json({ error }, { status, headers: noStore });
const seeOther = (location: string) => NextResponse.redirect(location, { status: 303, headers: noStore });

/** The consent form is same-origin: accept only our own Origin, or no Origin with a same-origin Referer. */
function sameOrigin(req: Request, origin: string): boolean {
  const header = req.headers.get("origin");
  if (header) return header === origin;
  const referer = req.headers.get("referer");
  if (!referer) return false;
  try {
    return new URL(referer).origin === origin;
  } catch {
    return false;
  }
}

/** Consent form target: re-validates the whole request, then issues a one-time code or sends access_denied. */
export async function POST(req: Request): Promise<Response> {
  if (!mcpServerEnabled()) return notFound();
  const origin = mcpAppOrigin();
  if (!origin || !sameOrigin(req, origin)) return reply(403, "forbidden");

  const user = await getUser();
  if (!user) return reply(401, "unauthenticated");

  const form = new URLSearchParams(await req.text());
  const repo = mcpRepository();
  const client = await repo.getClient(form.get("client_id") ?? "");
  const check = validateAuthorizeRequest(form, client);
  if (!check.ok && !check.redirectable) return reply(400, check.error);
  if (!check.ok) return seeOther(redirectWith(check.redirectUri, { error: check.error, state: check.state }));
  const { params } = check;

  if (form.get("decision") !== "allow") {
    return seeOther(redirectWith(params.redirectUri, { error: "access_denied", state: params.state }));
  }

  const workspaceId = form.get("workspace_id") ?? "";
  const memberships = await listMemberships(user.id);
  if (!memberships.some((m) => m.workspaceId === workspaceId)) return reply(403, "forbidden");

  const requested = form.get("locale") ?? "";
  const locale = LOCALES.find((l) => l === requested) ?? "en";
  let code: string;
  try {
    const connection = await repo.createConnection({ clientId: params.clientId, userId: user.id, workspaceId, locale });
    // Recorded before any code exists: if this write fails, nothing is issued.
    await recordNeonEventOrThrow({
      workspaceId,
      actorType: "user",
      actorId: user.id,
      event: "ai_connection.created",
      entityType: "mcp_connection",
      entityId: connection.id,
      locale,
      ipHash: ipHashFor(req),
      payload: { client_name: client?.clientName },
    });
    // Approving the same app for the same workspace again replaces the earlier connection.
    const previous = await repo.activeConnectionIds({ clientId: params.clientId, userId: user.id, workspaceId });
    for (const id of previous) {
      if (id !== connection.id) await endConnectionAudited(repo, recordNeonEvent, id, "replaced", "member");
    }
    code = await issueCode(repo, {
      connectionId: connection.id,
      redirectUri: params.redirectUri,
      codeChallenge: params.codeChallenge,
      resource: params.resource,
    });
  } catch {
    console.error("[mcp] authorization not completed", { category: "mcp_authorize_failed" });
    return reply(503, "temporarily_unavailable");
  }
  return seeOther(redirectWith(params.redirectUri, { code, state: params.state }));
}
