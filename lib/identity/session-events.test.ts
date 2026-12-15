// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest"
import {
  announceAuthSessionChange,
  AUTH_SESSION_CHANGE_KEY,
  subscribeAuthSessionChange,
} from "./session-events"

afterEach(() => {
  window.localStorage.clear()
  vi.restoreAllMocks()
})

it("writes an opaque marker for other tabs", () => {
  announceAuthSessionChange()
  expect(window.localStorage.getItem(AUTH_SESSION_CHANGE_KEY)).toMatch(/^\d+:\d+$/)
})

it("notifies subscribers for another tab's marker and stops after cleanup", () => {
  const listener = vi.fn()
  const stop = subscribeAuthSessionChange(listener)

  window.dispatchEvent(new StorageEvent("storage", {
    key: AUTH_SESSION_CHANGE_KEY, newValue: "switch:1",
  }))
  expect(listener).toHaveBeenCalledOnce()

  window.dispatchEvent(new StorageEvent("storage", {
    key: AUTH_SESSION_CHANGE_KEY, newValue: "switch:1",
  }))
  window.dispatchEvent(new StorageEvent("storage", {
    key: "unrelated", newValue: "ignored",
  }))
  expect(listener).toHaveBeenCalledOnce()

  stop()
  window.dispatchEvent(new StorageEvent("storage", {
    key: AUTH_SESSION_CHANGE_KEY, newValue: "switch:2",
  }))
  expect(listener).toHaveBeenCalledOnce()
})
