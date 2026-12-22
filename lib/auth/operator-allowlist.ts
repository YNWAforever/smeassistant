export function normalizeOperatorEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Fails closed on an absent, empty or separator-only allowlist, which is the
 * shipped default: OPERATOR_EMAILS is not set in .env.example.
 */
export function isAllowedOperatorEmail(email: string, allowlist = process.env.OPERATOR_EMAILS): boolean {
  const candidate = normalizeOperatorEmail(email ?? "");
  if (!candidate) return false;
  const allowed = (allowlist ?? "")
    .split(/[,;\s]+/)
    .map(normalizeOperatorEmail)
    .filter(Boolean);
  if (allowed.length === 0) return false;
  return allowed.includes(candidate);
}
