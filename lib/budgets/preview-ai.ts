import type { Pool } from "pg";

// A one-dollar, non-renewing rehearsal allowance. Reserve five cents per
// attempt, including a failed call or a streaming fallback. At the
// undiscounted DeepSeek V4.1 Flash rates ($0.30/$1.20 per million), even
// 50k input and 6k output tokens are under $0.023. Bound request size and
// message overhead, and refuse other models instead of carrying the rate over.
const MAX_ATTEMPTS = 20;
export function goPreviewLimited() {
  return process.env.VERCEL_ENV === "preview" && process.env.STUDIO_PREVIEW_AI_BUDGET_ID !== undefined;
}

export async function reservePreviewAttempt(db: Pick<Pool, "query">, id: string): Promise<boolean> {
  const result = await db.query(
    `INSERT INTO public.rate_limit_buckets (bucket_key, window_started_at, request_count, updated_at, expires_at)
     VALUES ($1, now(), 1, now(), 'infinity')
     ON CONFLICT (bucket_key) DO UPDATE
     SET request_count = rate_limit_buckets.request_count + 1, updated_at = now()
     WHERE rate_limit_buckets.request_count < $2
     RETURNING request_count`,
    ["studio-preview-ai:" + id, MAX_ATTEMPTS],
  );
  return result.rows.length === 1;
}

export async function allowGoPreviewCall(
  baseUrl: string, model: string, messages: readonly { content: string }[], maxTokens = 1000,
): Promise<boolean> {
  const id = process.env.STUDIO_PREVIEW_AI_BUDGET_ID ?? "";
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id) || !process.env.OPENCODE_API_KEY?.trim() ||
      baseUrl !== "https://opencode.ai/inference/go/v1" || model !== "deepseek-v4.1-flash" ||
      !Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > 6000 || messages.length > 128 ||
      messages.some(message => typeof message.content !== "string")) return false;
  try {
    if (Buffer.byteLength(JSON.stringify(messages), "utf8") > 48 * 1024) return false;
    const { getPool } = await import("@/lib/db/client");
    return await reservePreviewAttempt(getPool(), id);
  } catch {
    // No confirmed reservation means no network request.
    return false;
  }
}
