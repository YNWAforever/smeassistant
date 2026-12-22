/**
 * Kinnso MCP server feature flag (spec §9).
 *
 * On only for the exact string "true"; anything else (unset, "TRUE", "1",
 * " true") keeps every MCP, OAuth and discovery path answering 404 before auth,
 * rate limiting or the database, and hides the Settings section. Stored tokens
 * stay inert while the flag is off. Server-only.
 *
 * The environment record is a parameter so tests never depend on the ambient
 * process environment.
 */
export const MCP_FLAG_VARIABLE = "MCP_SERVER_ENABLED" as const;

export function mcpServerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[MCP_FLAG_VARIABLE] === "true";
}
