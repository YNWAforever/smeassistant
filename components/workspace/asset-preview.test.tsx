// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AssetPreview } from "./asset-preview";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const asset = {
  id: "asset",
  kind: "image" as const,
  storage_path: "workspace/asset/photo.jpg",
  filename: "photo.jpg",
  alt_text: "Photo",
  signedUrl: "https://fixture.test/expired",
};
const endpoint = "/api/workspaces/workspace/assets/asset/preview";

it("renews a failed lazy image once and offers a manual retry if the new preview also fails", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ url: "https://fixture.test/fresh" }))
    .mockResolvedValueOnce(Response.json({ url: "https://fixture.test/reloaded" }));
  vi.stubGlobal("fetch", fetch);
  render(<AssetPreview asset={asset} workspaceId="workspace" locale="en" />);
  fireEvent.error(screen.getByAltText("Photo"));
  expect(screen.getByRole("button", { name: "Loading preview…" })).toBeDisabled();
  expect(await screen.findByAltText("Photo")).toHaveAttribute("src", "https://fixture.test/fresh");
  fireEvent.error(screen.getByAltText("Photo"));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(endpoint, expect.objectContaining({ cache: "no-store" }));
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Reload preview" }));
  expect(await screen.findByAltText("Photo")).toHaveAttribute("src", "https://fixture.test/reloaded");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("uses a new server URL and cancels renewal of the previous preview", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValueOnce(Response.json({ url: "https://fixture.test/renewed-after-refresh" }));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<AssetPreview asset={asset} workspaceId="workspace" locale="en" />);
  fireEvent.error(screen.getByAltText("Photo"));
  const requestSignal = fetch.mock.calls[0]?.[1]?.signal;
  expect(requestSignal?.aborted).toBe(false);

  rerender(<AssetPreview asset={{ ...asset, signedUrl: "https://fixture.test/refreshed" }} workspaceId="workspace" locale="en" />);
  expect(requestSignal?.aborted).toBe(true);
  expect(screen.getByAltText("Photo")).toHaveAttribute("src", "https://fixture.test/refreshed");
  fireEvent.error(screen.getByAltText("Photo"));
  expect(await screen.findByAltText("Photo")).toHaveAttribute("src", "https://fixture.test/renewed-after-refresh");
  expect(fetch).toHaveBeenCalledTimes(2);
});

it("opens a PDF through the endpoint that checks permission and signs it on demand", () => {
  render(<AssetPreview asset={{ ...asset, kind: "menu", storage_path: "workspace/asset/menu.pdf", filename: "menu.pdf" }} workspaceId="workspace" locale="zh-HK" />);
  expect(screen.getByRole("link", { name: "開啟文件" })).toHaveAttribute("href", `${endpoint}?open=1`);
  expect(screen.queryByRole("img")).toBeNull();
});
