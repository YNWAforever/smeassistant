import "server-only"
import { z } from "zod"
import { marketCurrency } from "@/lib/workspace/offer-format"

const plain = (max: number, multiline = false, required = true) => z.string()
  .refine(value => !/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]/u.test(multiline ? value.replaceAll("\n", "") : value))
  .transform(value => value.trim())
  .refine(value => (!required || value.length > 0) && Array.from(value).length <= max)

const optional = (max: number) => plain(max, false, false).nullable().transform(value => value || null)
const date = z.string().date().refine(value => !value.startsWith("0000"))
export const digest = z.string().regex(/^[0-9a-f]{64}$/)
export const destinationSchema = z.object({
  recipient: plain(200), branch: plain(200).nullable(),
  expiresAt: z.string().datetime({ offset: true }).refine(value => /(?:Z|\+00:00)$/.test(value) && Date.parse(value) > Date.now()),
}).strict()

export const offerSchema = z.object({
  title: plain(200), details: plain(10000, true), terms: plain(10000, true, false),
  priceAmount: z.string().regex(/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/).nullable(),
  currency: z.enum(["HKD", "TWD"]).nullable(),
  validFrom: date, validUntil: date, revision: z.number().int().positive().safe(),
}).strict().refine(offer => {
  // Both supported markets use UTC+8. Also require the repository's SQL expiry check.
  const day = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
  return offer.validFrom <= day && day <= offer.validUntil && (offer.priceAmount === null) === (offer.currency === null)
})

export const snapshotSchema = z.object({
  businessName: plain(200), market: z.enum(["hk", "tw"]), locationName: plain(200),
  address: optional(500), district: optional(120), industry: optional(120), offer: offerSchema.nullable(),
}).strict().refine(({ market, offer }) => !offer?.currency || offer.currency === marketCurrency(market))

export type Snapshot = z.infer<typeof snapshotSchema>
export type Destination = z.infer<typeof destinationSchema>
export type Review = { snapshot: Snapshot; destination: Destination; fingerprint: string }
