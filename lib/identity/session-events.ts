export const AUTH_SESSION_CHANGE_KEY = "smeassistant.auth-session-change"
const AUTH_SESSION_CHANGE_CHANNEL = "smeassistant.auth-session-change"

let sequence = 0

function marker(): string {
  sequence += 1
  return `${Date.now()}:${sequence}`
}

/** Tell other same-origin tabs that the browser's managed session changed.
 * The marker contains no identity data and is safe to expose to storage. */
export function announceAuthSessionChange(): void {
  if (typeof window === "undefined") return
  const value = marker()
  try {
    window.localStorage.setItem(AUTH_SESSION_CHANGE_KEY, value)
  } catch {
    // Storage can be unavailable in hardened browsers. BroadcastChannel and
    // the focus/visibility checks remain independent signals.
  }
  if (typeof BroadcastChannel === "undefined") return
  let channel: BroadcastChannel | undefined
  try {
    channel = new BroadcastChannel(AUTH_SESSION_CHANGE_CHANNEL)
    channel.postMessage(value)
  } catch {
    // The storage event is enough when BroadcastChannel is unavailable.
  } finally {
    channel?.close()
  }
}

export function subscribeAuthSessionChange(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  let last = ""
  function receive(value: string | null): void {
    if (!value || value === last) return
    last = value
    listener()
  }
  function onStorage(event: StorageEvent): void {
    if (event.key === AUTH_SESSION_CHANGE_KEY) receive(event.newValue)
  }
  window.addEventListener("storage", onStorage)
  let channel: BroadcastChannel | undefined
  if (typeof BroadcastChannel !== "undefined") {
    try {
      channel = new BroadcastChannel(AUTH_SESSION_CHANGE_CHANNEL)
      channel.addEventListener("message", event => receive(typeof event.data === "string" ? event.data : null))
    } catch {
      channel = undefined
    }
  }
  return () => {
    window.removeEventListener("storage", onStorage)
    if (!channel) return
    channel.close()
    channel = undefined
  }
}
