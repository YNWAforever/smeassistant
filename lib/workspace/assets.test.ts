import { DatabaseError } from "pg";
import { beforeEach, describe, expect, it, vi } from "vitest";
const fake = vi.hoisted(() => ({ list: vi.fn(), insert: vi.fn(), updateRights: vi.fn(), get: vi.fn(), upload: vi.fn(), remove: vi.fn(), sign: vi.fn() }));
vi.mock("@/lib/repositories/assets", () => ({ assetRepository: () => fake }));
vi.mock("@/lib/storage/private-blob", () => ({ createPrivateBlobStorage: () => fake }));
import { getAsset, signedUrlFor, assetLocationScope, assetUsableByAction, insertAsset, listAssets, safeFilename, isAllowedMime, storagePathFor, updateAssetRights } from "./assets";
const row = { id: "a1", workspace_id: "ws", location_id: "loc", kind: "image", storage_path: "ws/a1/lunch.jpg", filename: "lunch.jpg", rights_status: "needs_review", rights_confirmed_at: null };
const input = { id: "a1", workspaceId: "ws", locationId: null, kind: "image" as const, filename: "lunch.jpg", contentType: "image/jpeg", bytes: new Uint8Array([1]), altText: null, uploadedBy: "u", locale: "zh-HK" as const, ipHash: null };
beforeEach(() => { vi.resetAllMocks(); fake.remove.mockResolvedValue(undefined); fake.list.mockResolvedValue([row]); fake.sign.mockResolvedValue("https://signed/fixture"); fake.insert.mockImplementation(async r => r); });
it("keeps safe filenames and MIME allowlist", () => { expect(safeFilename("../../lunch set:v2?.JPG", "image/jpeg")).toBe("lunch-setv2.JPG"); expect(safeFilename("", "image/png")).toBe("asset.png"); expect(isAllowedMime("image/svg+xml")).toBe(false); expect(storagePathFor("ws", "a", "menu.pdf")).toBe("ws/a/menu.pdf"); });
it.each([
  ["text/plain", "txt"],
  ["text/markdown", "md"],
  ["text/csv", "csv"],
])("keeps %s filename extensions without permitting legacy uploads", (mime, extension) => {
  expect(isAllowedMime(mime)).toBe(false);
  expect(safeFilename("", mime)).toBe(`asset.${extension}`);
  expect(safeFilename("notes", mime)).toBe(`notes.${extension}`);
});
it("signs previews 60sec and permits explicit unsigned reads", async () => {
  expect(await listAssets("ws", [{ id: "loc", name: "Main" }])).toMatchObject([{ signedUrl: "https://signed/fixture", locationName: "Main" }]);
  expect(fake.sign).toHaveBeenCalledWith("workspace-assets", row.storage_path, 60);
  expect(await listAssets("ws", [], { signedUrls: false })).toMatchObject([{ signedUrl: null }]);
});
it("inserts needs_review only after private upload", async () => {
  await insertAsset(input);
  expect(fake.upload).toHaveBeenCalledWith("workspace-assets", row.storage_path, input.bytes, { contentType: "image/jpeg", overwrite: false });
  expect(fake.insert).toHaveBeenCalledWith(
    expect.objectContaining({ rights_status: "needs_review", rights_confirmed_at: null, storage_path: row.storage_path }),
    { locale: "zh-HK", kind: "image", filename: "lunch.jpg", bytes: 1, content_type: "image/jpeg" },
  );
});
it("removes the uploaded object after a confirmed SQL rejection", async () => {
  const rejected = Object.assign(new DatabaseError("audit denied", 0, "error"), { severity: "ERROR", code: "42501" });
  fake.insert.mockRejectedValue(rejected);
  await expect(insertAsset(input)).rejects.toThrow("asset_insert_failed");
  expect(fake.remove).toHaveBeenCalledWith("workspace-assets", [row.storage_path]);
  expect(fake.get).not.toHaveBeenCalled();
});

it("recovers an existing asset after losing the insert acknowledgement", async () => {
  const committed = { ...row, uploaded_by: input.uploadedBy };
  fake.insert.mockRejectedValue(new Error("connection terminated"));
  fake.get.mockResolvedValue(committed);
  expect(await insertAsset(input)).toBe(committed);
  expect(fake.get).toHaveBeenCalledWith(input.workspaceId, input.id);
  expect(fake.remove).not.toHaveBeenCalled();
});

it("preserves the winning object when a keyed upload hits a duplicate row", async () => {
  const committed = { ...row, uploaded_by: input.uploadedBy };
  const duplicate = Object.assign(new DatabaseError("duplicate asset", 0, "error"), { severity: "ERROR", code: "23505" });
  fake.insert.mockRejectedValue(duplicate);
  fake.get.mockResolvedValue(committed);
  await expect(insertAsset(input)).resolves.toBe(committed);
  expect(fake.remove).not.toHaveBeenCalled();
});

it("keeps the private object when the commit outcome is unknown", async () => {
  fake.insert.mockRejectedValue(new Error("connection terminated"));
  fake.get.mockResolvedValue(null);
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(insertAsset(input)).rejects.toThrow("asset_insert_failed");
    expect(fake.remove).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("[workspace/assets] upload outcome unknown", { category: "asset_upload_outcome_unknown" });
  } finally {
    log.mockRestore();
  }
});
it("does not insert if upload fails", async () => { fake.upload.mockRejectedValue(new Error("storage")); await expect(insertAsset(input)).rejects.toThrow("asset_storage_upload_failed"); expect(fake.insert).not.toHaveBeenCalled(); });
it("does not sign a tampered foreign workspace path", async () => { fake.list.mockResolvedValue([{ ...row, storage_path: "other/a1/lunch.jpg" }]); expect(await listAssets("ws")).toMatchObject([{ signedUrl: null }]); expect(fake.sign).not.toHaveBeenCalled(); });
it("keeps signing failures distinct from SQL failure", async () => { fake.sign.mockRejectedValue(new Error("storage")); expect(await listAssets("ws")).toMatchObject([{ signedUrl: null }]); fake.list.mockRejectedValue(new Error("sql")); await expect(listAssets("ws")).rejects.toThrow(); });
it("passes the rights and audit decision to the tenant-scoped repository", async () => {
  const decision = { workspaceId: "ws", assetId: "a1", locationId: "loc", rightsStatus: "approved", actorId: "u", locale: "zh-HK", ipHash: null } as const;
  fake.updateRights.mockResolvedValue(row);
  expect(await updateAssetRights(decision)).toBe(row);
  expect(fake.updateRights).toHaveBeenCalledWith(decision);
});

describe("assetUsableByAction", () => {
  // P2.3 item 15. The trap in the obvious version of this rule: treating
  // `location_id === null` as "unscoped, filter it out". It means the opposite
  // -- the asset belongs to the whole workspace -- which is the convention
  // components/workspace/assets-view.tsx already uses. Getting it backwards
  // denies owners their own assets.
  const owned = { location_id: "loc-1" };
  const foreign = { location_id: "loc-2" };
  const shared = { location_id: null };

  it("lets an action use an asset from its own location", () => {
    expect(assetUsableByAction(owned, "loc-1", null)).toBe(true);
  });

  it("refuses another location's asset", () => {
    expect(assetUsableByAction(foreign, "loc-1", null)).toBe(false);
  });

  it("lets any action use a workspace-wide asset", () => {
    expect(assetUsableByAction(shared, "loc-1", null)).toBe(true);
    expect(assetUsableByAction(shared, null, null)).toBe(true);
    expect(assetUsableByAction(shared, "loc-1", ["loc-9"])).toBe(true);
  });

  it("gives an all-locations action only the workspace-wide assets", () => {
    // Its output goes everywhere, so one shop's photo would be wrong on the rest.
    expect(assetUsableByAction(owned, null, null)).toBe(false);
    expect(assetUsableByAction(shared, null, null)).toBe(true);
  });

  it("refuses a location asset outside a manager's scope", () => {
    expect(assetUsableByAction(owned, "loc-1", ["loc-1"])).toBe(true);
    expect(assetUsableByAction(owned, "loc-1", ["loc-9"])).toBe(false);
  });
});

describe("assetLocationScope", () => {
  it("scopes managers only", () => {
    expect(assetLocationScope({ role: "manager", locationScope: ["loc-1"] })).toEqual(["loc-1"]);
    expect(assetLocationScope({ role: "manager", locationScope: null })).toBeNull();
    expect(assetLocationScope({ role: "owner", locationScope: ["loc-1"] })).toBeNull();
    expect(assetLocationScope({ role: "viewer", locationScope: ["loc-1"] })).toBeNull();
  });
});

it("keeps conversation originals out of legacy listings and signing, including deleted-location assets",async()=>{
  const privateRow={...row,kind:"document",location_id:null,storage_path:"ws/a1/__conversation_document__/private.txt"};
  fake.list.mockResolvedValue([privateRow]);fake.get.mockResolvedValue(privateRow);
  expect(await listAssets("ws")).toEqual([]);
  expect(await getAsset("ws","a1")).toBeNull();
  expect(await signedUrlFor(privateRow.storage_path)).toBeNull();expect(fake.sign).not.toHaveBeenCalled();
});
