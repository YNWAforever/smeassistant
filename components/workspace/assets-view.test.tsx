// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AssetsView, type AssetsViewProps } from "./assets-view";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/zh-HK/owner/shop/business/assets", useSearchParams: () => new URLSearchParams() }));
it("keeps the viewer on Assets with one-line role copy and an Ask owner upload primary", () => {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(<AssetsView locale="zh-HK" workspaceId="ws" workspaceSlug="shop" timezone="Asia/Hong_Kong" role="viewer" location="all" locations={[]} assets={[]} canUpload={false} canUploadWorkspaceWide={false} />);
  expect(root.querySelector("h1")).not.toBeNull();
  expect([...root.querySelectorAll("button")].find(b => b.textContent?.includes("問店主改"))?.hasAttribute("disabled")).toBe(true);
  expect(root.querySelector(".role-notice")?.textContent).toBe("你睇到，改要問店主。");
});

it("links approved editable images to the caption form in the appropriate location", () => {
  const photo: AssetsViewProps["assets"][number] = {
    id: "asset-1", workspace_id: "ws", location_id: "branch", kind: "image",
    storage_path: "ws/asset-1/photo.jpg", filename: "photo.jpg", alt_text: null,
    rights_status: "approved", rights_confirmed_at: null, uploaded_by: null,
    created_at: "2026-11-20T08:00:00Z", signedUrl: null, locationName: "North", inScope: true,
  };
  const locations = [{ id: "branch", slug: "north", name: "North", canUpload: true }];
  function captionHref(asset: typeof photo, overrides: Partial<AssetsViewProps> = {}) {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(<AssetsView locale="zh-HK" workspaceId="ws" workspaceSlug="shop" timezone="Asia/Hong_Kong"
      role="manager" location="all" locations={locations} assets={[asset]} canUpload={false} canUploadWorkspaceWide={false} {...overrides} />);
    return root.querySelector(".asset-grid a[href$='#caption-draft']")?.getAttribute("href");
  }
  const north = "/zh-HK/owner/shop/actions/new?photo=asset-1&location=north#caption-draft";
  expect(captionHref(photo)).toBe(north);
  expect(captionHref({ ...photo, location_id: null }, { location: "north", canUpload: true })).toBe(north);
  expect(captionHref({ ...photo, location_id: null })).toBeUndefined();
  expect(captionHref({ ...photo, inScope: false })).toBeUndefined();
  expect(captionHref({ ...photo, rights_status: "needs_review" })).toBeUndefined();
  expect(captionHref({ ...photo, rights_status: "rejected" })).toBeUndefined();
  expect(captionHref({ ...photo, kind: "menu" })).toBeUndefined();
  expect(captionHref(photo, { role: "viewer" })).toBeUndefined();
});
