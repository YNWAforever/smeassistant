import { brandRepository } from "@/lib/repositories/brand";
import { recordNeonEvent } from "@/lib/workspace/audit";

/**
 * Brand profile read/write (CLAUDE.md §3.2.3 `brand_profiles`, §3.9 owner-only
 * settings). One row per workspace, upserted on the primary key; the claim
 * route seeds the defaults, so a missing row reads as the defaults here too.
 * Every save writes a `brand.updated` audit event (§3.11).
 */
export const BRAND_VOICES = ["warm", "professional", "playful", "direct"] as const;
export type BrandVoice = (typeof BRAND_VOICES)[number];

export const BRAND_LANGUAGES = ["zh-HK", "zh-TW", "en"] as const;
export type BrandLanguage = (typeof BRAND_LANGUAGES)[number];

export interface BrandProfile {
  workspaceId: string;
  voice: BrandVoice;
  /** The core voice retains its compatibility fallback; settings require a persisted valid selection. */
  voiceConfigured?: boolean;
  approvedClaims: string[];
  prohibitedTerms: string[];
  languages: BrandLanguage[];
  facts: Record<string, string>;
  updatedAt: string | null;
  revisionId?:string|null;
  revisions?:Array<{id:string;createdAt:string;source:string;actorId:string|null;profile:BrandInput|null}>;
}

export interface BrandInput {
  voice: BrandVoice;
  approved_claims: string[];
  prohibited_terms: string[];
  languages: BrandLanguage[];
  facts: Record<string, string>;
  expectedRevisionId?:string|null;
}

export type BrandParse = { ok: true; brand: BrandInput } | { ok: false; error: string };

export interface BrandRow {
  workspace_id: string;
  voice: string | null;
  approved_claims: string[] | null;
  prohibited_terms: string[] | null;
  languages: string[] | null;
  facts: unknown;
  updated_at: string | null;
  current_revision_id?:string|null;
}

const MAX_LIST_ITEMS = 50;
const MAX_ITEM_LENGTH = 200;
const MAX_FACTS = 50;
const MAX_FACT_KEY = 80;
const MAX_FACT_VALUE = 500;
const VOICE_SET = new Set<string>(BRAND_VOICES);
const LANGUAGE_SET = new Set<string>(BRAND_LANGUAGES);

function isVoice(value: unknown): value is BrandVoice {
  return typeof value === "string" && VOICE_SET.has(value);
}

function stringList(value: unknown, field: string): { ok: true; list: string[] } | { ok: false; error: string } {
  if (value == null) return { ok: true, list: [] };
  if (!Array.isArray(value) || value.length > MAX_LIST_ITEMS) return { ok: false, error: `${field} must be a list of at most ${MAX_LIST_ITEMS} entries` };
  const list: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return { ok: false, error: `${field} entries must be strings` };
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > MAX_ITEM_LENGTH) return { ok: false, error: `${field} entries must be at most ${MAX_ITEM_LENGTH} characters` };
    list.push(trimmed);
  }
  return { ok: true, list: [...new Set(list)] };
}

function factsRecord(value: unknown): { ok: true; facts: Record<string, string> } | { ok: false; error: string } {
  if (value == null) return { ok: true, facts: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "facts must be an object of strings" };
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_FACTS) return { ok: false, error: `facts must have at most ${MAX_FACTS} entries` };
  const facts: Record<string, string> = {};
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key) continue;
    if (key.length > MAX_FACT_KEY) return { ok: false, error: `facts keys must be at most ${MAX_FACT_KEY} characters` };
    if (typeof rawValue !== "string") return { ok: false, error: "facts values must be strings" };
    if (rawValue.length > MAX_FACT_VALUE) return { ok: false, error: `facts values must be at most ${MAX_FACT_VALUE} characters` };
    facts[key] = rawValue.trim();
  }
  return { ok: true, facts };
}

/** Validate a PUT body. Unknown keys are ignored; every listed field is checked. */
export function parseBrandBody(raw: unknown): BrandParse {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  if (!isVoice(body.voice)) return { ok: false, error: "voice must be warm, professional, playful or direct" };
  const claims = stringList(body.approved_claims, "approved_claims");
  if (!claims.ok) return claims;
  const prohibited = stringList(body.prohibited_terms, "prohibited_terms");
  if (!prohibited.ok) return prohibited;
  const languages = stringList(body.languages, "languages");
  if (!languages.ok) return languages;
  if (languages.list.some((l) => !LANGUAGE_SET.has(l))) return { ok: false, error: "languages must be zh-HK, zh-TW or en" };
  if (!languages.list.length) return { ok: false, error: "languages must include at least one language" };
  const facts = factsRecord(body.facts);
  if (!facts.ok) return facts;
  return {
    ok: true,
    brand: {
      voice: body.voice,
      approved_claims: claims.list,
      prohibited_terms: prohibited.list,
      languages: languages.list as BrandLanguage[],
      facts: facts.facts,
    },
  };
}

export function defaultBrand(workspaceId: string): BrandProfile {
  return { workspaceId, voice: "warm", voiceConfigured: false, approvedClaims: [], prohibitedTerms: [], languages: ["zh-HK"], facts: {}, updatedAt: null };
}

function rowToBrand(row: BrandRow): BrandProfile {
  const facts: Record<string, string> = {};
  if (row.facts && typeof row.facts === "object" && !Array.isArray(row.facts)) {
    for (const [key, value] of Object.entries(row.facts as Record<string, unknown>)) if (typeof value === "string") facts[key] = value;
  }
  return {
    workspaceId: row.workspace_id,
    voice: isVoice(row.voice) ? row.voice : "warm",
    voiceConfigured: isVoice(row.voice),
    approvedClaims: Array.isArray(row.approved_claims) ? row.approved_claims.filter((c): c is string => typeof c === "string") : [],
    prohibitedTerms: Array.isArray(row.prohibited_terms) ? row.prohibited_terms.filter((c): c is string => typeof c === "string") : [],
    languages: Array.isArray(row.languages) ? (row.languages.filter((l): l is BrandLanguage => LANGUAGE_SET.has(l)) as BrandLanguage[]) : ["zh-HK"],
    facts,
    updatedAt: row.updated_at,
    revisionId:row.current_revision_id ?? null,
  };
}

/**
 * The profile's first approved claim (what a run copies into a task's
 * approved_claim), or null when there is none. One read, no history: task
 * cards use it to tell a typed claim from a copied one.
 */
export async function brandPrimaryClaim(workspaceId: string): Promise<string | null> {
  const data = await brandRepository().get(workspaceId);
  return data ? rowToBrand(data).approvedClaims[0] ?? null : null;
}

export async function getBrand(workspaceId: string): Promise<BrandProfile> {
  const repo=brandRepository();
  const data = await repo.get(workspaceId);
  if(!data)return defaultBrand(workspaceId);
  const history=data.current_revision_id?await repo.history(workspaceId):[];
  return {...rowToBrand(data),revisions:history.map(r=>{const parsed=parseBrandBody(r.profile);return {id:r.id,createdAt:r.created_at,source:r.source,actorId:r.actor_id,profile:parsed.ok?parsed.brand:null}})};
}

export interface PutBrandInput {
  workspaceId: string;
  actorId: string;
  brand: BrandInput;
  locale?: string | null;
  ipHash?: string | null;
  now?: Date;
  expectedRevisionId?:string|null;
}

export async function putBrand(input: PutBrandInput): Promise<BrandProfile> {
  const {profile:data,revisionId}=await brandRepository().saveBrandRevision({workspaceId:input.workspaceId,actorId:input.actorId,profile:{...input.brand},expectedRevisionId:input.expectedRevisionId ?? null});

  await recordNeonEvent({
    workspaceId: input.workspaceId,
    actorType: "user",
    actorId: input.actorId,
    event: "brand.updated",
    entityType: "brand_profile",
    entityId: input.workspaceId,
    locale: input.locale ?? null,
    ipHash: input.ipHash ?? null,
    payload: {
      revision_id:revisionId,
      voice: input.brand.voice,
      languages: input.brand.languages,
      approved_claims: input.brand.approved_claims.length,
      prohibited_terms: input.brand.prohibited_terms.length,
      facts: Object.keys(input.brand.facts).length,
    },
  });

  return rowToBrand(data);
}

/**
 * Owner-journey QA F-04: facts an owner typed into a task can be added to the
 * shop profile in one tap. Validated with the same rules as a full brand save;
 * keys are trimmed and must be non-empty.
 */
export function parseFactsPatch(raw: unknown): { ok: true; facts: Record<string, string> } | { ok: false; error: string } {
  const body = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const parsed = factsRecord(body.facts);
  if (!parsed.ok) return parsed;
  const facts: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.facts)) {
    const cleanKey = key.trim();
    if (!cleanKey || !value) return { ok: false, error: "facts keys and values must not be empty" };
    facts[cleanKey] = value;
  }
  if (!Object.keys(facts).length) return { ok: false, error: "facts must include at least one entry" };
  return { ok: true, facts };
}

/**
 * Adds or updates the given facts and keeps everything else in the profile as
 * it is. Written as a normal revision against the revision just read, so a
 * concurrent Business-page save is never overwritten; one retry on conflict.
 */
export async function mergeBrandFacts(input: { workspaceId: string; actorId: string; facts: Record<string, string>; locale?: string | null; ipHash?: string | null }): Promise<BrandProfile> {
  for (let attempt = 0; ; attempt++) {
    const current = await getBrand(input.workspaceId);
    // Saving a profile also records its voice. Never let a facts-only save
    // pick "warm" on the owner's behalf; they set the profile up first.
    if (!current.voiceConfigured) throw new Error("brand_profile_unset");
    const facts = { ...current.facts, ...input.facts };
    if (Object.keys(facts).length > MAX_FACTS) throw new Error("brand_facts_full");
    try {
      return await putBrand({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        brand: { voice: current.voice, approved_claims: current.approvedClaims, prohibited_terms: current.prohibitedTerms, languages: current.languages, facts },
        expectedRevisionId: current.revisionId ?? null,
        locale: input.locale ?? null,
        ipHash: input.ipHash ?? null,
      });
    } catch (error) {
      if (attempt === 0 && error instanceof Error && error.message === "brand_revision_conflict") continue;
      throw error;
    }
  }
}
