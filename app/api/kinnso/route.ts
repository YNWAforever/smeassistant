import { z } from "zod"
import { authorizeWorkspaceRequest } from "@/lib/auth"
import { boundedJson } from "@/lib/connectors/http"
import { enforceRateLimit } from "@/lib/security/rate-limit"
import { digest } from "@/lib/kinnso/schema"
import { matches, pageOwner, PartnerError, senderFor } from "@/lib/kinnso/sender"
import { readSource } from "@/lib/kinnso/source"

const selection = z.object({
  workspaceId: z.string().uuid(), owner: digest, locationId: z.string().uuid(), offerId: z.string().uuid().nullable(), codeHash: digest,
})
const input = z.discriminatedUnion("action", [
  selection.extend({ action: z.literal("preview") }).strict(),
  selection.extend({ action: z.literal("deliver"), approved: z.literal(true), fingerprint: digest }).strict(),
])

function reply(status: number, body: object = { ok: false }) {
  return Response.json(body, { status, headers: { Date: new Date().toUTCString(), "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" } })
}

async function currentOwner({ workspaceId, locationId, owner }: z.infer<typeof selection>) {
  const auth = await authorizeWorkspaceRequest({ id: workspaceId }, { minRole: "owner", locationId })
  if (!auth.ok) return reply(auth.status === 401 ? 401 : 403)
  const member = auth.membership
  if (!auth.user.verified || member.role !== "owner" || member.userId !== auth.user.id || member.workspaceId !== workspaceId ||
      !matches(pageOwner(member) ?? "", owner)) return reply(403)
  return member
}

export async function POST(req: Request) {
  try {
    const url = new URL(req.url)
    const site = req.headers.get("sec-fetch-site")
    if (url.search || req.headers.get("origin") !== url.origin || (site && site !== "same-origin")) return reply(403)
    if (!/^application\/json(?:;|$)/i.test(req.headers.get("content-type") ?? "")) return reply(400)
    const sender = senderFor(url.origin)
    if (!sender) return reply(503)
    const parsed = input.safeParse(await boundedJson(new Response(req.body, { headers: req.headers }), 2048).catch(() => null))
    if (!parsed.success) return reply(400)
    const body = parsed.data
    const { workspaceId, locationId, offerId, codeHash, owner } = body
    const member = await currentOwner(body)
    if (member instanceof Response) return member
    const limit = await enforceRateLimit({ req, scope: "action_mutation", identifiers: ["kinnso", member.userId], failClosed: true })
    if (!limit.allowed) return reply(limit.unavailable ? 503 : 429)
    const source = await readSource(member, locationId, offerId)
    if (!source) return reply(409)
    const destination = await sender.preview(codeHash)
    const fingerprint = sender.fingerprint([owner, workspaceId, locationId, offerId, codeHash, source, destination])
    if (body.action === "preview") return reply(200, { destination, snapshot: source.snapshot, fingerprint })
    if (!matches(fingerprint, body.fingerprint)) return reply(409)

    // A partner round trip can take seconds. Check again immediately before disclosure.
    const current = await currentOwner(body)
    if (current instanceof Response) return current
    const fresh = await readSource(current, locationId, offerId)
    if (!fresh || JSON.stringify(fresh) !== JSON.stringify(source)) return reply(409)
    if (Date.parse(destination.expiresAt) <= Date.now()) return reply(410)
    await sender.deliver(codeHash, fresh.snapshot)
    return reply(200, { ok: true })
  } catch (error) {
    return reply(error instanceof PartnerError ? error.status : 503)
  }
}
