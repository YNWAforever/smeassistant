/**
 * The public origin the MCP server advertises (spec §4): APP_ORIGIN reduced to
 * `scheme://host[:port]`, so a trailing slash or path never leaks into an
 * issuer or endpoint URL. Null when unset or unparseable; callers fail closed.
 */
export function mcpAppOrigin(env: Record<string, string | undefined> = process.env): string | null {
  const raw = env.APP_ORIGIN?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
