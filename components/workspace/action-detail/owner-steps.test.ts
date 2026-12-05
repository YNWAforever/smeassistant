import { expect, it } from "vitest"
import { editorStep } from "./owner-steps"

it("opens review for a saved manual draft with outstanding generation inputs", () => {
  const state = { isApprovedCurrent: false, dirty: false, approval: "draft", selectedVersion: { id: "v1", author_type: "user" }, editingVersionId: null, showInputForm: true }
  expect(editorStep(state)).toBe(1)
  expect(editorStep({ ...state, editingVersionId: "v1" })).toBe(0)
  expect(editorStep({ ...state, dirty: true })).toBe(0)
  expect(editorStep({ ...state, selectedVersion: null })).toBe(0)
  expect(editorStep({ ...state, selectedVersion: { id: "v1", author_type: "agent" } })).toBe(0)
})
