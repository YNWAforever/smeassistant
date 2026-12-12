import "server-only"
import { createHmac, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import type { Membership } from "@/lib/auth"
import { boundedJson } from "@/lib/connectors/http"
import { destinationSchema, digest, snapshotSchema, type Snapshot } from "./schema"

const path = "/api/partners/smeassistant"
const production = "https://kinnso-os.vercel.app" + path
const loopback = /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/
const reviewed = z.object({ ok: z.literal(true), data: destinationSchema }).strict()
const delivered = z.object({ ok: z.literal(true), data: z.object({ receiptId: z.string().uuid() }).strict() }).strict()

function endpoint() {
  if (process.env.VERCEL || process.env.VERCEL_ENV) {
    return process.env.VERCEL === "1" && process.env.VERCEL_ENV === "production" &&
      process.env.NODE_ENV === "production" && !process.env.SME_TEST_IDENTITY ? production : null
  }
  const url = process.env.KINNSO_SME_LOCAL_URL
  const rehearsal = process.env.NODE_ENV === "test" || process.env.NODE_ENV === "development" || process.env.KINNSO_SME_LOCAL_TEST === "true"
  if (!rehearsal || !url?.endsWith(path) || !loopback.test(url.slice(0, -path.length))) return null
  return URL.canParse(url) ? url : null
}

function mac(key: string, value: string) {
  return createHmac("sha256", key).update(value, "utf8").digest("hex")
}

// Bind the page as well as the review. A tab opened by a previous owner must reload.
export function pageOwner(member: Membership) {
  const key = process.env.KINNSO_SME_BRIDGE_SECRET
  if (member.role !== "owner" || !key || !digest.safeParse(key).success || !endpoint()) return null
  return mac(key, "owner\n" + JSON.stringify([member.userId, member.workspaceId, member.workspaceSlug, member.role, member.locationScope]))
}

export function matches(expected: string, received: string) {
  return expected.length === received.length && timingSafeEqual(Buffer.from(expected), Buffer.from(received))
}

export class PartnerError extends Error {
  constructor(readonly status: 410 | 429 | 409) {
    super("handoff_rejected")
  }
}

export function senderFor(origin: string) {
  const url = endpoint()
  const key = process.env.KINNSO_SME_BRIDGE_SECRET
  if (!url || !key || !digest.safeParse(key).success) return null
  if (url === production ? !origin.startsWith("https://") || loopback.test(origin) : !loopback.test(origin)) return null

  const post = async (payload: { action: "preview"; codeHash: string } | { action: "deliver"; codeHash: string; snapshot: Snapshot }) => {
    const body = JSON.stringify({ version: 1, ...payload })
    if (Buffer.byteLength(body) > 65536) throw new PartnerError(409)
    const timestamp = String(Math.floor(Date.now() / 1000))
    const response = await fetch(url, {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(6000), body,
      headers: {
        "content-type": "application/json", "x-kinnso-timestamp": timestamp,
        "x-kinnso-signature": mac(key, "kinnso.sme.v1\n" + timestamp + "\n" + body),
      },
    })
    if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel()
      // A used code may still preview, but a different snapshot cannot be replayed.
      if (payload.action === "deliver" && response.status === 409) throw new PartnerError(410)
      if (response.status === 429 || response.status === 409) throw new PartnerError(response.status)
      if ([400, 404, 410].includes(response.status)) throw new PartnerError(410)
      throw new Error("handoff_unavailable")
    }
    return boundedJson(response, 8192)
  }

  return {
    fingerprint: (values: unknown[]) => mac(key, "review\n" + JSON.stringify(values)),
    async preview(codeHash: string) {
      return reviewed.parse(await post({ action: "preview", codeHash: digest.parse(codeHash) })).data
    },
    async deliver(codeHash: string, snapshot: Snapshot) {
      return delivered.parse(await post({ action: "deliver", codeHash: digest.parse(codeHash), snapshot: snapshotSchema.parse(snapshot) })).data
    },
  }
}
