/**
 * Ask Kinnso's "Make this a task" link carries the owner's request to
 * Actions › New. The words go through this tab's sessionStorage, never the
 * URL, so they stay out of history, logs and referrers. The form reads them
 * with `peekNewTaskGoal` and clears them with `clearNewTaskGoal` once the owner
 * edits or submits, so they are used for one task only.
 */
const STORAGE_KEY = "kinnso:new-task-goal"

type Handoff = { templateKey: string; objective: string }

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage
  } catch {
    return null
  }
}

export function stashNewTaskGoal(templateKey: string, objective: string): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify({ templateKey, objective } satisfies Handoff))
  } catch {
    // Storage can be unavailable (private mode, quota): the form simply starts empty.
  }
}

/** The goal stashed for `templateKey`, or null. Reads only, so it is safe as a render snapshot. */
export function peekNewTaskGoal(templateKey: string): string | null {
  try {
    const raw = storage()?.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object") return null
    const { templateKey: key, objective } = parsed as Partial<Handoff>
    return key === templateKey && typeof objective === "string" && objective.trim() ? objective : null
  } catch {
    return null
  }
}

export function clearNewTaskGoal(): void {
  try {
    storage()?.removeItem(STORAGE_KEY)
  } catch {
    // Nothing to clear.
  }
}

/** For `useSyncExternalStore`: the stash only changes through this tab's own clicks. */
export function subscribeNewTaskGoal(): () => void {
  return () => {}
}
