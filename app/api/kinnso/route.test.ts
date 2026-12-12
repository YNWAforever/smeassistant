import { createHash, createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { authorizeWorkspaceRequest } from "@/lib/auth"
import { enforceRateLimit } from "@/lib/security/rate-limit"
import { offerRepository } from "@/lib/repositories/offers"
import { workspaceReadRepository } from "@/lib/repositories/workspace-read"
import { pageOwner, senderFor } from "@/lib/kinnso/sender"
import { senderOptions } from "@/lib/kinnso/source"
import { fixture } from "@/lib/kinnso/fixture"
import { POST } from "./route"

vi.mock("@/lib/auth", async (original) => ({ ...await original<typeof import("@/lib/auth")>(), authorizeWorkspaceRequest: vi.fn() }))
vi.mock("@/lib/security/rate-limit", () => ({ enforceRateLimit: vi.fn() }))
vi.mock("@/lib/repositories/offers", () => ({ offerRepository: vi.fn() }))
vi.mock("@/lib/repositories/workspace-read", () => ({ workspaceReadRepository: vi.fn() }))

const { member, workspace, location, offer, code, secret, snapshot } = fixture
const origin = "http://127.0.0.1:3100"
const url = "http://127.0.0.1:3200/api/partners/smeassistant"
const recipient = { recipient: "Peak Café", branch: "Pier", expiresAt: "2026-12-13T02:15:00.000Z" }
const codeHash = createHash("sha256").update(code).digest("hex")
const remote = vi.fn<typeof fetch>()
const success = (data: unknown) => Response.json({ ok: true, data })
const auth = { ok: true as const, user: { id: member.userId, email: member.email, verified: true }, membership: member }
const get = vi.fn()
const list = vi.fn()
const locations = vi.fn()
const workspaces = vi.fn()
function preview() {
  return { action: "preview", workspaceId: workspace.id, owner: pageOwner(member), locationId: location.id, offerId: offer.id, codeHash }
}
function request(input: unknown, headers = {}, path = "/api/kinnso") {
  return POST(new Request(origin + path, {
    method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify(input),
  }))
}
async function approval() {
  const body = preview()
  const res = await request(body)
  expect(res.status).toBe(200)
  expect(res.headers.get("cache-control")).toContain("no-store")
  const review = await res.json()
  expect(review).toEqual({ snapshot, destination: recipient, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) })
  return { ...body, action: "deliver", approved: true, fingerprint: review.fingerprint }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-12-13T02:00Z"))
  vi.stubEnv("VERCEL", undefined)
  vi.stubEnv("VERCEL_ENV", undefined)
  vi.stubEnv("KINNSO_SME_LOCAL_URL", url)
  vi.stubEnv("KINNSO_SME_BRIDGE_SECRET", secret)
  vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "true")
  get.mockResolvedValue(offer)
  list.mockResolvedValue([offer])
  locations.mockResolvedValue([location])
  workspaces.mockResolvedValue([workspace])
  vi.mocked(authorizeWorkspaceRequest).mockResolvedValue(auth)
  vi.mocked(enforceRateLimit).mockResolvedValue({ allowed: true, retryAfterSeconds: 0 })
  vi.mocked(workspaceReadRepository).mockReturnValue({ workspaces, locations } as unknown as ReturnType<typeof workspaceReadRepository>)
  vi.mocked(offerRepository).mockReturnValue({ get, list } as unknown as ReturnType<typeof offerRepository>)
  remote.mockImplementation(async (_, init) => success(JSON.parse(String(init?.body)).action === "preview"
    ? recipient : { receiptId: "99000000-0000-4000-8000-000000000001" }))
  vi.stubGlobal("fetch", remote)
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe("private owner handoff", () => {
  it("provides the server clock for preview expiry without changing the JSON body", async () => {
    const res = await request(preview())
    expect(res.headers.get("date")).toBe(new Date().toUTCString())
    expect(await res.json()).toEqual({ snapshot, destination: recipient, fingerprint: expect.any(String) })
  })

  it("maps only the partner delivery conflict to an unusable code", async () => {
    const body = await approval()
    const conflict = () => Response.json({ ok: false, code: "conflict" }, { status: 409 })
    remote.mockResolvedValueOnce(success(recipient)).mockResolvedValueOnce(conflict())
    const res = await request(body)
    expect(res.status).toBe(410)
    expect(await res.json()).toEqual({ ok: false })
    remote.mockResolvedValueOnce(conflict())
    expect((await request(preview())).status).toBe(409)
  })

  it("rechecks the destination and signs only wire v1 fields, including identical retries", async () => {
    const body = await approval()
    for (const attempt of [1, 2]) {
      const response = await request(body)
      expect(response.status, String(attempt)).toBe(200)
      expect(await response.json()).toEqual({ ok: true })
    }
    expect(remote).toHaveBeenCalledTimes(5)
    for (const [index, [endpoint, init]] of remote.mock.calls.entries()) {
      expect(endpoint).toBe(url)
      expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit", cache: "no-store", signal: expect.any(AbortSignal) })
      const payload = String(init?.body)
      const time = String(Math.floor(Date.now() / 1000))
      expect(init?.headers).toEqual({
        "content-type": "application/json", "x-kinnso-timestamp": time,
        "x-kinnso-signature": createHmac("sha256", secret).update("kinnso.sme.v1\n" + time + "\n" + payload).digest("hex"),
      })
      expect(JSON.parse(payload)).toEqual([2, 4].includes(index)
        ? { version: 1, action: "deliver", codeHash, snapshot }
        : { version: 1, action: "preview", codeHash })
    }
  })

  it("requires same-origin private JSON, explicit approval and a strict input shape", async () => {
    for (const headers of [{ origin: "" }, { origin: "https://other.test" }, { "sec-fetch-site": "same-site" }, { "content-type": "text/plain" }]) {
      expect((await request(preview(), headers)).ok).toBe(false)
    }
    for (const change of [{ snapshot }, { action: "deliver" }, { approved: false }, { code }, { codeHash: "bad" }, { owner: "x".repeat(5000) }]) {
      expect((await request({ ...preview(), ...change })).status).toBe(400)
    }
    expect((await request(preview(), {}, "/api/kinnso?test=1")).ok).toBe(false)
    expect(remote).not.toHaveBeenCalled()
  })

  it("rejects revoked, switched and out-of-scope owners before contacting the partner", async () => {
    const body = await approval()
    remote.mockClear()
    for (const change of [{ role: "manager" as const }, { role: "viewer" as const }, { workspaceId: offer.id }, { userId: offer.id }, { locationScope: [] }]) {
      vi.mocked(authorizeWorkspaceRequest).mockResolvedValue({ ...auth, membership: { ...member, ...change }, user: { ...auth.user, id: change.userId ?? member.userId } })
      expect((await request(body)).status).toBe(403)
    }
    vi.mocked(authorizeWorkspaceRequest).mockResolvedValue({ ok: false, status: 401, code: "unauthenticated" })
    expect((await request(body)).status).toBe(401)
    expect(remote).not.toHaveBeenCalled()
  })

  it("binds the exact recipient, code, branch, snapshot, offer scope and revision", async () => {
    const body = await approval()
    for (const change of [{ fingerprint: "1".repeat(64) }, { codeHash: "b".repeat(64) }, { offerId: null }]) {
      expect((await request({ ...body, ...change })).status).toBe(409)
    }
    remote.mockResolvedValueOnce(success({ ...recipient, branch: null }))
    expect((await request(body)).status).toBe(409)
    locations.mockResolvedValueOnce([{ ...location, name: "Changed" }])
    expect((await request(body)).status).toBe(409)
    for (const change of [{ revision: 9 }, { locationId: null }, { terms: "New" }]) {
      get.mockResolvedValueOnce({ ...offer, ...change })
      expect((await request(body)).status).toBe(409)
    }
    expect(remote.mock.calls.every(([, init]) => JSON.parse(String(init?.body)).action === "preview")).toBe(true)
  })

  it("blocks revocation or source changes during the final partner lookup", async () => {
    const body = await approval()
    remote.mockClear()
    remote.mockImplementationOnce(async () => {
      vi.mocked(authorizeWorkspaceRequest).mockResolvedValueOnce({ ok: false, code: "forbidden", status: 403 })
      return success(recipient)
    })
    expect((await request(body)).status).toBe(403)
    remote.mockImplementationOnce(async () => {
      get.mockResolvedValueOnce({ ...offer, revision: offer.revision + 1 })
      return success(recipient)
    })
    expect((await request(body)).status).toBe(409)
    expect(remote).toHaveBeenCalledTimes(2)
  })

  it("supports a workspace-wide TWD offer from local midnight through the last second", async () => {
    const tw = { ...workspace, market: "tw" }
    const shared = { ...offer, locationId: null, currency: "TWD", priceAmount: 0 }
    for (const time of ["2026-12-12T16:00:00Z", "2026-12-13T15:59:59Z"]) {
      vi.setSystemTime(new Date(time))
      get.mockResolvedValueOnce(shared)
      workspaces.mockResolvedValueOnce([tw])
      remote.mockResolvedValueOnce(success({ ...recipient, expiresAt: new Date(Date.now() + 300000).toISOString() }))
      const response = await request(preview())
      expect(await response.json()).toMatchObject({ snapshot: { market: "tw", offer: { currency: "TWD", priceAmount: "0" } } })
    }
    vi.setSystemTime(new Date("2026-12-13T16:00:00Z"))
    expect((await request(preview())).status).toBe(409)
    expect(remote).toHaveBeenCalledTimes(2)
  })

  it("excludes demos, foreign rows, incomplete, unsafe or inactive offers before preview", async () => {
    for (const change of [{ is_demo: true }, { business_name: null }, { market: "cn" }, { industry: "x".repeat(121) }]) {
      workspaces.mockResolvedValueOnce([{ ...workspace, ...change }])
      expect((await request(preview())).ok).toBe(false)
    }
    locations.mockResolvedValueOnce([{ ...location, workspace_id: offer.id }])
    expect((await request(preview())).ok).toBe(false)
    for (const change of [
      { workspaceId: location.id }, { locationId: offer.id }, { status: "draft" }, { status: "archived" }, { confirmedAt: null },
      { expired: true }, { validFrom: "2026-12-14" }, { validUntil: "2026-12-12" }, { validFrom: "2026-02-31" },
      { currency: "TWD" }, { priceAmount: 0.001 }, { revision: 0 }, { terms: "x\u202ey" }, { title: "A\nB" }, { details: "  " },
    ]) {
      get.mockResolvedValueOnce({ ...offer, ...change })
      expect((await request(preview())).ok).toBe(false)
    }
    expect(remote).not.toHaveBeenCalled()
  })

  it("distinguishes a failed offer list from an empty one without blocking the location", async () => {
    list.mockRejectedValueOnce(new Error("unavailable"))
    expect(await senderOptions(member, workspace.market, [location])).toMatchObject({
      offersUnavailable: true, offers: null, locations: [{ id: location.id }],
    })
    expect((await request({ ...preview(), offerId: null })).status).toBe(200)
  })

  it("uses eligible choices only, keeps location-only working with offers dark", async () => {
    list.mockResolvedValueOnce([offer, { ...offer, status: "draft" }, { ...offer, locationId: workspace.id }])
    const options = await senderOptions(member, workspace.market, [location])
    expect(options?.offers).toEqual([{ id: offer.id, title: offer.title, locationId: location.id }])
    vi.stubEnv("OFFER_PROMOTIONS_ENABLED", "false")
    expect((await senderOptions(member, workspace.market, [location]))?.offers).toBeNull()
    expect(list).toHaveBeenCalledTimes(1)
    expect((await request(preview())).ok).toBe(false)
    expect(await (await request({ ...preview(), offerId: null })).json()).toMatchObject({ snapshot: { ...snapshot, offer: null } })
    expect(get).not.toHaveBeenCalled()
  })

  it("fails closed for outages, malformed replies and throttling without reflecting input", async () => {
    vi.mocked(enforceRateLimit).mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 10 })
    expect((await request(preview())).status).toBe(429)
    workspaces.mockRejectedValueOnce(new Error(codeHash))
    expect((await request(preview())).status).toBe(503)
    expect(remote).not.toHaveBeenCalled()
    for (const response of [success({ ...recipient, id: offer.id }), success({ ...recipient, expiresAt: "2020-01-01T00:00:00Z" }), Response.json({ code: codeHash }, { status: 410 })]) {
      remote.mockResolvedValueOnce(response)
      const result = await request(preview())
      expect(result.ok).toBe(false)
      expect(result.headers.get("cache-control")).toContain("no-store")
      expect(await result.text()).not.toContain(codeHash)
    }
    const body = await approval()
    remote.mockResolvedValueOnce(success(recipient)).mockResolvedValueOnce(success({ receiptId: "bad" }))
    expect((await request(body)).status).toBe(503)
    remote.mockRejectedValueOnce(new Error("timeout"))
    expect((await request(body)).status).toBe(503)
  })
})

describe("destination isolation", () => {
  it("has no production fallback on local or preview hosts, nor a production override", async () => {
    for (const invalid of [undefined, "a".repeat(63), "A".repeat(64)]) {
      vi.stubEnv("KINNSO_SME_BRIDGE_SECRET", invalid)
      expect(senderFor(origin)).toBeNull()
    }
    vi.stubEnv("KINNSO_SME_BRIDGE_SECRET", secret)
    expect(senderFor("https://host.test")).toBeNull()
    for (const invalid of [undefined, url + "?q=1", url.replace("127.0.0.1", "example.test"), url + "/other"]) {
      vi.stubEnv("KINNSO_SME_LOCAL_URL", invalid)
      expect(senderFor(origin)).toBeNull()
    }
    vi.stubEnv("KINNSO_SME_LOCAL_URL", url)
    vi.stubEnv("VERCEL", "1")
    vi.stubEnv("VERCEL_ENV", "preview")
    vi.stubEnv("NODE_ENV", "production")
    expect(senderFor(origin)).toBeNull()
    expect(senderFor("https://host.test")).toBeNull()
    vi.stubEnv("VERCEL_ENV", "production")
    const sender = senderFor("https://host.test")!
    await sender.preview(codeHash)
    expect(remote.mock.calls[0][0]).toBe("https://kinnso-os.vercel.app/api/partners/smeassistant")
  })
})
