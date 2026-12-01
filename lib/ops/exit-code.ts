/**
 * One exit-code contract for every ops command, so an alert wired to one works
 * for all of them: clear is success, attention is a finding, anything else
 * means the check could not judge and must not be read as "clear".
 */
export const OPS_EXIT = { clear: 0, attention: 1, error: 2 } as const;

export type OpsStatus = "clear" | "attention";

export function exitCodeFor(status: OpsStatus): typeof OPS_EXIT.clear | typeof OPS_EXIT.attention {
  return status === "clear" ? OPS_EXIT.clear : OPS_EXIT.attention;
}
