// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const replace = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }), usePathname: () => "/en/owner/shop/conversation/notes" }));
import { ConversationView, type ConversationViewProps } from "./conversation-view";
import { conversationCopy } from "@/lib/copy-conversation";
import { conversationDesignCopy } from "@/lib/copy-conversation-design";
import { conversationImportsKey, readConversationImports } from "@/lib/workspace/conversation-imports";
import { CONVERSATION_LIMITS, readConversationThreads, writeConversationThreads } from "@/lib/workspace/conversation-store";
const props: ConversationViewProps = { locale: "en", timezone: "Asia/Singapore", workspaceSlug: "shop", workspaceName: "Shop", location: "branch", locationName: "Branch", scope: { userId: "u", workspaceId: "w", locationId: "l" }, initialThreadId: undefined, actions: [{ id: "a1", title: "Real work", versionId: "v1" }] };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); replace.mockClear(); push.mockClear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function addNote(note: string) {
  fireEvent.change(screen.getByLabelText("Your note"), { target: { value: note } });
  fireEvent.click(screen.getByRole("button", { name: "Save local note" }));
  await screen.findByText(note, { selector: ".conversation-note" });
}
it.each([
  {
    locale: "en",
    privacy: ["only in this browser on this device", "do not sync to other devices", "no cloud backup", "Anyone using this browser profile can read them", "clearing site data deletes them"],
    limits: ["Per account, workspace and location", "50 threads", "40 notes per thread", "4,000 characters per note"],
    boundary: ["not AI replies or drafts", "not shared through linked tasks", "does not confirm work or count a delivery", "Ask Kinnso"],
  },
  {
    locale: "zh-HK",
    privacy: ["只留喺呢部裝置嘅呢個瀏覽器", "唔會同步去其他裝置", "冇雲端備份", "同一瀏覽器設定檔嘅人可以讀到", "清除網站資料會刪除筆記"],
    limits: ["每個帳戶、工作空間同分店範圍", "50 個討論串", "每串最多 40 則筆記", "每則最多 4,000 字元"],
    boundary: ["唔係 AI 回覆或草稿", "唔會透過連結嘅待辦分享", "儲存唔代表確認工作，唔會計作交付", "問 Kinnso"],
  },
  {
    locale: "zh-TW",
    privacy: ["只留在這台裝置的這個瀏覽器", "不會同步到其他裝置", "沒有雲端備份", "同一瀏覽器設定檔的人可以讀到", "清除網站資料會刪除筆記"],
    limits: ["每個帳戶、工作空間和分店範圍", "50 個討論串", "每串最多 40 則筆記", "每則最多 4,000 字元"],
    boundary: ["不是 AI 回覆或草稿", "不會透過連結的待辦分享", "儲存不代表確認工作，不計入交付", "問 Kinnso"],
  },
] as const)("shows $locale Park privacy, existing limits and note boundaries without opening a disclosure", async ({ locale, privacy, limits, boundary }) => {
  const view = render(<ConversationView {...props} locale={locale} />);
  await screen.findByLabelText(conversationCopy[locale].note);
  const privacyNote = view.container.querySelector(".conversation-boundaries .limitation-note")!;
  const localNote = view.container.querySelector(".conversation-local-note")!;
  for (const text of privacy) expect(privacyNote).toHaveTextContent(text);
  for (const text of limits) expect(localNote).toHaveTextContent(text);
  for (const text of boundary) expect(screen.getByText(conversationCopy[locale].boundary)).toHaveTextContent(text);
  expect(privacyNote).toBeVisible();
  expect(localNote).toBeVisible();
  expect(privacyNote.closest("details")).toBeNull();
  expect(localNote.closest("details")).toBeNull();
});
it("documents the approved Stage C Park decision, unchanged store limits and release holds", () => {
  const doc = readFileSync("docs/implementation/conversation-home-stage-c.md", "utf8");
  for (const text of [
    "Stage C = Park", "Willy Approve via Grok Master (GM) answering t299s1216",
    "not server-private", "not deeper local ops", "not ACL cloud storage",
    "no server copy, sync, backup or collaboration sharing",
    "Production conversation flag still OFF", "Stage D remains held", "Today remains the default home",
    "conversation-home-stage-1.md", "lib/workspace/conversation-store.ts", "CONVERSATION_LIMITS",
    "conversationCopy.privacy", "conversationDesignCopy.localNote", "conversationCopy.boundary",
    "localStorage keys", "merge algorithm", "limit values",
  ]) expect(doc).toContain(text);
  for (const [name, value] of Object.entries(CONVERSATION_LIMITS)) {
    expect(doc).toContain(`| \`${name}\` | ${value.toLocaleString("en-US")} |`);
  }
});
it.each(["en", "zh-HK", "zh-TW"] as const)("keeps the visible %s primary CTA honest before and after saving a local note", async locale => {
  const t = conversationCopy[locale];
  render(<ConversationView {...props} locale={locale} />);
  const save = await screen.findByRole("button", { name: t.save });
  expect(save).toHaveTextContent(t.save);
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText(t.note), { target: { value: "Local note" } });
  expect(save).toHaveTextContent(t.save);
  expect(save).toBeEnabled();
  fireEvent.click(save);
  await screen.findByText("Local note", { selector: ".conversation-note" });
  expect(save).toHaveTextContent(t.save);
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: t.newThread }));
  expect(save).toHaveTextContent(t.save);
  expect(save).toBeDisabled();
});
it("renders recent local-note timestamps in the workspace timezone without changing the stored instant", async () => {
  const updatedAt = "2026-10-30T20:09:08.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Preview note", notes: ["Preview note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  const view = render(<ConversationView {...props} locale="zh-HK" />);
  const recent = await screen.findByRole("button", { name: "Preview note" });
  expect(recent.querySelector("time")).toHaveTextContent("2026年10月31日 上午4:09");
  expect(recent.querySelector("time")).toHaveAttribute("datetime", updatedAt);
  view.rerender(<ConversationView {...props} locale="zh-HK" timezone="America/New_York" />);
  expect(recent.querySelector("time")).toHaveTextContent("2026年10月30日 下午4:09");
});
it("prefills from six existing templates without saving or sending a request", async () => {
  render(<ConversationView {...props} />);
  await screen.findByLabelText("Your note");
  const buttons = screen.getAllByRole("button", { name: /Use template:/ });
  expect(buttons).toHaveLength(6);
  fireEvent.click(buttons[0]);
  expect((screen.getByLabelText("Your note") as HTMLTextAreaElement).value.length).toBeGreaterThan(0);
  expect(localStorage.length).toBe(0);
});
it("keeps threads independent across reload, links only real actions and resets synchronously on scope changes", async () => {
  const view = render(<ConversationView {...props} />);
  await screen.findByLabelText("Your note"); await addNote("First private note");
  fireEvent.change(screen.getByLabelText("Link existing task"), { target: { value: "a1" } });
  expect(screen.getAllByRole("link", { name: "Open saved version" })[0]).toHaveAttribute("href", "/en/owner/shop/actions/a1?location=branch&version=v1");
  fireEvent.click(screen.getByRole("button", { name: "New thread" })); await addNote("Second private note");
  expect(screen.queryByText("First private note", { selector: ".conversation-note" })).not.toBeInTheDocument();
  view.unmount();
  const restored = render(<ConversationView {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "First private note" }));
  expect(screen.getByText("First private note", { selector: ".conversation-note" })).toBeInTheDocument();
  restored.rerender(<ConversationView {...props} scope={{ ...props.scope, userId: "other" }} />);
  expect(screen.queryByText("First private note", { selector: ".conversation-note" })).not.toBeInTheDocument();
  await screen.findByText("No local threads yet.");
});
it("shows persistent Studio discussions and the continue bridge when the Studio is enabled", async () => {
  render(<ConversationView
    {...props}
    studioEnabled
    studioConversations={[{ id: "c1", title: "Persistent idea", lastMessageAt: "2026-11-09T00:00:00Z" }]}
  />);
  expect(await screen.findByText("Persistent discussions")).toBeInTheDocument();
  expect(screen.queryByLabelText("Your note")).not.toBeInTheDocument();
  expect(screen.getByText("This screen saves local notes")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Browser-only notes" }));
  expect(await screen.findByLabelText("Your note")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Persistent idea/ })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?chat=c1&location=branch",
  );
  expect(screen.getByRole("link", { name: "New discussion" })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?new=1&location=branch",
  );
  expect(screen.getByRole("link", { name: "Discuss with Kinnso" })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?action=a1&location=branch",
  );
  await addNote("Bridge this note");
  expect(screen.getByRole("button", { name: "Continue with Kinnso" })).toBeInTheDocument();
});

it("imports all local threads and links each one to its persistent copy", async () => {
  const conversation = (id: string, title: string) => ({
    id, title, status: "active", locationId: null,
    createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z",
  });
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
    conversations: [conversation("c1", "Second note"), conversation("c2", "First note")],
    messageCount: 2,
  }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);

  render(<StrictMode><ConversationView {...props} studioEnabled /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  await screen.findByLabelText("Your note");
  await addNote("First note");
  fireEvent.click(screen.getByRole("button", { name: "New thread" }));
  await addNote("Second note");

  fireEvent.click(screen.getByRole("button", { name: /Import all to Kinnso/ }));
  expect(await screen.findByText("Local threads are now in Kinnso.")).toBeInTheDocument();
  expect(fetchMock).toHaveBeenCalledWith("/api/studio/conversations/import-bulk", expect.objectContaining({ method: "POST" }));
  expect(screen.getByRole("button", { name: "Second note" })).toHaveTextContent("Second note");
  expect(screen.getByRole("link", { name: /Open persistent copy/ })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?chat=c1&location=branch",
  );
});

it("imports the full local scope: 26+ threads with every note, a 140-character title and 20 cited documents each", async () => {
  const documentVersionIds = Array.from({ length: 20 }, (_, index) => `11111111-1111-4111-8111-${String(index + 1).padStart(12, "0")}`);
  const createdAt = "2026-11-09T00:00:00.000Z";
  const threads = Array.from({ length: 26 }, (_, threadIndex) => ({
    id: `t${threadIndex}`,
    title: `${"長".repeat(139)}${String.fromCharCode(0x4e00 + threadIndex)}`,
    notes: Array.from({ length: 40 }, (_, noteIndex) => `Thread ${threadIndex + 1} note ${noteIndex + 1}`),
    actionIds: [],
    documentVersionIds,
    createdAt,
    updatedAt: createdAt,
  }));
  writeConversationThreads(localStorage, props.scope, threads);
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({
      conversations: body.threads.map((thread: { title: string }, index: number) => ({
        id: `c${index}`, title: thread.title, status: "active", locationId: null,
        createdAt, updatedAt: createdAt, lastMessageAt: createdAt,
      })),
      messageCount: body.threads.reduce((total: number, thread: { notes: string[] }) => total + thread.notes.length, 0),
    }), { status: 201, headers: { "content-type": "application/json" } });
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<StrictMode><ConversationView {...props} studioEnabled /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  await screen.findByRole("button", { name: /Import all to Kinnso/ });
  fireEvent.click(screen.getByRole("button", { name: /Import all to Kinnso/ }));
  expect(await screen.findByText("Local threads are now in Kinnso.")).toBeInTheDocument();

  const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  expect(body.threads).toHaveLength(26);
  for (const thread of body.threads) {
    expect(thread.title).toHaveLength(140);
    expect(thread.notes).toHaveLength(40);
    expect(thread.documentVersionIds).toEqual(documentVersionIds);
    expect(thread.localThreadId).toEqual(expect.stringMatching(/^t\d+$/));
  }
  expect(new Set(body.threads.map((thread: { localThreadId: string }) => thread.localThreadId))).toEqual(new Set(threads.map((thread) => thread.id)));
});

it("imports one thread with its exact local id and opens the persistent copy", async () => {
  const conversation = { id: "c1", title: "Bridge this note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ conversation }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  render(<StrictMode><ConversationView {...props} studioEnabled /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  await addNote("Bridge this note");
  fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));

  await waitFor(() => expect(push).toHaveBeenCalledWith("/en/owner/shop/conversation?chat=c1&location=branch"));
  expect(fetchMock).toHaveBeenCalledWith("/api/studio/conversations/import", expect.objectContaining({ method: "POST" }));
  const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  expect(typeof sent.localThreadId).toBe("string");
  expect(sent.localThreadId.trim()).toBe(sent.localThreadId);
  expect(readConversationImports(localStorage, props.scope)).toEqual({ [sent.localThreadId]: "c1" });
});

it("keeps a successful import linked for this tab when localStorage refuses the mapping", async () => {
  const conversation = { id: "c1", title: "Session bridge", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({
    conversations: [conversation],
    messageCount: 1,
  }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const view = render(<StrictMode><ConversationView {...props} studioEnabled /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  await addNote("Session bridge");
  const setItem = Storage.prototype.setItem;
  const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === window.localStorage && key === conversationImportsKey(props.scope)) throw new Error("quota");
    return setItem.call(this, key, value);
  });
  fireEvent.click(screen.getByRole("button", { name: /Import all to Kinnso/ }));

  expect(await screen.findByText(conversationDesignCopy.en.importLimitedStorage)).toBeInTheDocument();
  expect(readConversationImports(localStorage, props.scope)).toEqual({});
  view.unmount();

  // Navigating away and back: the session copy still links the note, so it is
  // not offered for import again.
  render(<StrictMode><ConversationView {...props} studioEnabled studioConversations={[{ id: "c1", title: "Session bridge", lastMessageAt: "2026-11-09T00:00:00Z" }]} /></StrictMode>);
  expect(await screen.findByText(conversationDesignCopy.en.importLimitedStorage)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Session bridge" }));
  expect(screen.getByRole("link", { name: /Open persistent copy/ })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?chat=c1&location=branch",
  );
  expect(screen.queryByRole("button", { name: "Continue with Kinnso" })).not.toBeInTheDocument();

  spy.mockRestore();
  fireEvent.click(screen.getByRole("button", { name: conversationDesignCopy.en.retrySave }));
  await waitFor(() => expect(screen.queryByText(conversationDesignCopy.en.importLimitedStorage)).not.toBeInTheDocument());
  const persisted = readConversationImports(localStorage, props.scope);
  expect(Object.keys(persisted)).toHaveLength(1);
  expect(Object.values(persisted)).toEqual(["c1"]);
});

it("merges another tab's append and this tab's note instead of replacing the thread", async () => {
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Shared thread", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  render(<ConversationView {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "Shared thread" }));
  // The other tab saved while this one still has the previous snapshot.
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Shared thread", notes: ["Seed note", "Other tab note"], actionIds: [], createdAt: updatedAt, updatedAt: "2026-11-09T00:00:01.000Z" }]);
  await addNote("This tab note");
  await waitFor(() => expect(readConversationThreads(localStorage, props.scope).threads[0].notes).toEqual(["Seed note", "Other tab note", "This tab note"]));
});

it("imports a pending note whose local save was refused", async () => {
  const conversation = { id: "c1", title: "Seed note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ conversation }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
  await addNote("Pending quota note");
  fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  expect(sent.notes).toEqual(["Seed note", "Pending quota note"]);
});

it("imports all pending notes when localStorage refuses the saves", async () => {
  const conversation = { id: "c1", title: "Seed note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ conversations: [conversation], messageCount: 2 }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
  await addNote("Pending bulk note");
  fireEvent.click(screen.getByRole("button", { name: /Import all to Kinnso/ }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  expect(sent.threads[0].notes).toEqual(["Seed note", "Pending bulk note"]);
});

it("does not navigate a late import after the owner selects another thread", async () => {
  let settle!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { settle = resolve })));
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [
    { id: "t1", title: "Late thread", notes: ["Late note"], actionIds: [], createdAt: updatedAt, updatedAt },
    { id: "t2", title: "Selected thread", notes: ["Selected note"], actionIds: [], createdAt: updatedAt, updatedAt },
  ]);
  render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Late thread" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: "Selected thread" }));
  await act(async () => {
    settle(new Response(JSON.stringify({ conversation: { id: "c1", title: "Late note", status: "active", locationId: null, createdAt: updatedAt, updatedAt, lastMessageAt: updatedAt } }), { status: 201, headers: { "content-type": "application/json" } }));
  });
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(push).not.toHaveBeenCalled();
  expect(readConversationImports(localStorage, props.scope)).toEqual({ t1: "c1" });
  fireEvent.click(screen.getByRole("button", { name: "Late thread" }));
  expect(screen.getByRole("link", { name: /Open persistent copy/ })).toHaveAttribute("href", "/en/owner/shop/conversation?chat=c1&location=branch");
});

it("lets a newer server title replace the optimistic imported row", async () => {
  const conversation = { id: "c1", title: "Imported title", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ conversations: [conversation], messageCount: 1 }), { status: 201, headers: { "content-type": "application/json" } })));
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Imported title", notes: ["Imported title"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  const view = render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(screen.getByRole("button", { name: /Import all to Kinnso/ }));
  await screen.findByText("Local threads are now in Kinnso.");
  expect(await screen.findByRole("link", { name: /Imported title/ })).toBeInTheDocument();
  view.rerender(<ConversationView {...props} studioEnabled studioConversations={[{ id: "c1", title: "Renamed on server", lastMessageAt: updatedAt }]} />);
  expect(await screen.findByRole("link", { name: /Renamed on server/ })).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: /Imported title/ })).not.toBeInTheDocument();
});

it("imports an edit that is still committing when Continue is clicked", async () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let releaseFirst: (() => void) | undefined;
  let firstRequest = true;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, callback: () => Promise<unknown> | unknown) => {
        if (firstRequest) {
          firstRequest = false;
          return new Promise((resolve) => { releaseFirst = () => resolve(callback()); });
        }
        return Promise.resolve().then(callback);
      },
    },
  });
  const conversation = { id: "c1", title: "Seed note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ conversation }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const updatedAt = "2026-11-09T00:00:00.000Z";
    writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
    render(<ConversationView {...props} studioEnabled />);
    fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
    fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
    await addNote("Queued note");
    fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));
    await act(async () => { releaseFirst?.(); await Promise.resolve(); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
    expect(sent.notes).toEqual(["Seed note", "Queued note"]);
  } finally {
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
    else Reflect.deleteProperty(navigator, "locks");
  }
});

it("rebases an overlapping edit over another tab's note without duplicating the first edit", async () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let releaseFirst: (() => void) | undefined;
  let firstRequest = true;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, callback: () => Promise<unknown> | unknown) => {
        if (firstRequest) {
          firstRequest = false;
          return new Promise((resolve) => { releaseFirst = () => resolve(callback()); });
        }
        return Promise.resolve().then(callback);
      },
    },
  });
  try {
    const updatedAt = "2026-11-09T00:00:00.000Z";
    writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
    render(<ConversationView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
    await addNote("First pending note");
    // The other tab persists its own note before this tab's first lock settles.
    writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note", "Other tab note"], actionIds: [], createdAt: updatedAt, updatedAt: "2026-11-09T00:00:01.000Z" }]);
    await addNote("Second pending note");
    await act(async () => { releaseFirst?.(); await Promise.resolve(); });
    await waitFor(() => expect(readConversationThreads(localStorage, props.scope).threads[0].notes).toEqual(["Seed note", "Other tab note", "First pending note", "Second pending note"]));
  } finally {
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
    else Reflect.deleteProperty(navigator, "locks");
  }
});

it("does not re-append the first edit when a second save overlaps it in the same tab", async () => {
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  let releaseFirst: (() => void) | undefined;
  let firstRequest = true;
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, callback: () => Promise<unknown> | unknown) => {
        if (firstRequest) {
          firstRequest = false;
          return new Promise((resolve) => { releaseFirst = () => resolve(callback()); });
        }
        return Promise.resolve().then(callback);
      },
    },
  });
  try {
    const updatedAt = "2026-11-09T00:00:00.000Z";
    writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
    render(<ConversationView {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
    await addNote("First pending note");
    await addNote("Second pending note");
    await act(async () => { releaseFirst?.(); await Promise.resolve(); });
    await waitFor(() => expect(readConversationThreads(localStorage, props.scope).threads[0].notes).toEqual(["Seed note", "First pending note", "Second pending note"]));
  } finally {
    if (originalLocks) Object.defineProperty(navigator, "locks", originalLocks);
    else Reflect.deleteProperty(navigator, "locks");
  }
});

it("imports pending notes over another tab's persisted append without losing either", async () => {
  const conversation = { id: "c1", title: "Seed note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ conversation }), { status: 201, headers: { "content-type": "application/json" } }));
  vi.stubGlobal("fetch", fetchMock);
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Seed note" }));
  await addNote("Pending A");
  // Another tab persists its append while this tab's write is refused.
  blocked.mockRestore();
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Seed note", notes: ["Seed note", "Other tab B"], actionIds: [], createdAt: updatedAt, updatedAt: "2026-11-09T00:00:01.000Z" }]);
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
  await addNote("Pending C");
  fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const sent = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body));
  expect(sent.notes).toEqual(["Seed note", "Other tab B", "Pending A", "Pending C"]);
});

it("hides import actions from a viewer and explains who can import", async () => {
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Viewer note", notes: ["Viewer note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  render(<ConversationView {...props} studioEnabled canImport={false} />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Viewer note" }));
  expect(screen.getByText(conversationDesignCopy.en.importRestricted)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Continue with Kinnso" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Import all to Kinnso/ })).not.toBeInTheDocument();
});

it("does not navigate or publish after the notes screen unmounts while an import is in flight", async () => {
  let settle!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { settle = resolve })));
  const view = render(<StrictMode><ConversationView {...props} studioEnabled /></StrictMode>);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  await addNote("Unmounted bridge note");
  fireEvent.click(screen.getByRole("button", { name: "Continue with Kinnso" }));
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  view.unmount();
  await act(async () => {
    settle(new Response(JSON.stringify({ conversation: { id: "c1", title: "Unmounted bridge note", status: "active", locationId: null, createdAt: "2026-11-09T00:00:00Z", updatedAt: "2026-11-09T00:00:00Z", lastMessageAt: "2026-11-09T00:00:00Z" } }), { status: 201, headers: { "content-type": "application/json" } }));
  });
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(push).not.toHaveBeenCalled();
  expect(readConversationImports(localStorage, props.scope)).toEqual({});
});

it("reflects another tab's mapping through a storage event", async () => {
  const updatedAt = "2026-11-09T00:00:00.000Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Shared note", notes: ["Shared note"], actionIds: [], createdAt: updatedAt, updatedAt }]);
  render(<ConversationView {...props} studioEnabled />);
  fireEvent.click(await screen.findByRole("button", { name: "Browser-only notes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Shared note" }));
  expect(screen.queryByRole("link", { name: /Open persistent copy/ })).not.toBeInTheDocument();

  localStorage.setItem(conversationImportsKey(props.scope), JSON.stringify({ t1: "c1" }));
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key: conversationImportsKey(props.scope) }));
  });

  expect(await screen.findByRole("link", { name: /Open persistent copy/ })).toHaveAttribute(
    "href",
    "/en/owner/shop/conversation?chat=c1&location=branch",
  );
});

it("discloses blocked storage honestly and keeps an unsaved note in memory", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
  render(<ConversationView {...props} />); await screen.findByLabelText("Your note"); await addNote("Unsaved note");
  expect(screen.getByRole("alert")).toHaveTextContent("could not be saved");
});
it("shows a missing-thread state and never falls back to another thread's notes", async () => {
  render(<ConversationView {...props} initialThreadId="unknown" />);
  expect(await screen.findByText("This local thread is unavailable in this account, workspace and location." )).toBeInTheDocument();
});
it("keeps dictionary keys identical across locales", () => {
  expect(Object.keys(conversationCopy.en)).toEqual(Object.keys(conversationCopy["zh-HK"]));
  expect(Object.keys(conversationCopy.en)).toEqual(Object.keys(conversationCopy["zh-TW"]));
});

it("retains unsaved on-screen notes across same-scope server rerenders", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  const view = render(<ConversationView {...props} />);
  await screen.findByLabelText("Your note"); await addNote("Keep this unsaved note");
  view.rerender(<ConversationView {...props} scope={{ ...props.scope }} />);
  expect(screen.getByText("Keep this unsaved note", { selector: ".conversation-note" })).toBeInTheDocument();
});

it("keeps the unsaved warning when switching away from a thread whose write failed", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  render(<ConversationView {...props} />); await screen.findByLabelText("Your note"); await addNote("Remember unsaved status");
  fireEvent.click(screen.getByRole("button", { name: "New thread" }));
  fireEvent.click(screen.getByRole("button", { name: "Remember unsaved status" }));
  expect(screen.getByRole("alert")).toHaveTextContent("could not be saved");
});
it("does not overwrite unknown stored notes when reading storage is blocked", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
  const writes = vi.spyOn(Storage.prototype, "setItem");
  render(<ConversationView {...props} />); await screen.findByLabelText("Your note"); await addNote("Session only note");
  expect(writes).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("could not be saved");
});

it("does not label unsubmitted composer text as saved when linking a task", async () => {
  render(<ConversationView {...props} />); await screen.findByLabelText("Your note"); await addNote("Saved initial note");
  fireEvent.change(screen.getByLabelText("Your note"), { target: { value: "Unsubmitted note" } });
  fireEvent.change(screen.getByLabelText("Link existing task"), { target: { value: "a1" } });
  expect(screen.queryByText("Saved in this browser")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Your note")).toHaveValue("Unsubmitted note");
});

it("flushes all pending local thread changes when a later write succeeds", async () => {
  const blocked = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
  const view = render(<ConversationView {...props} />); await screen.findByLabelText("Your note"); await addNote("Pending first thread");
  fireEvent.click(screen.getByRole("button", { name: "New thread" }));
  blocked.mockRestore(); await addNote("Persisted second thread");
  view.unmount(); render(<ConversationView {...props} />);
  expect(await screen.findByRole("button", { name: "Pending first thread" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Persisted second thread" })).toBeInTheDocument();
});

it("reveals the target note when a same-scope navigation adds a thread", async () => {
  const time = "2026-11-09T00:00:00Z";
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: "Target", notes: ["Target note"], actionIds: [], createdAt: time, updatedAt: time }]);
  const view = render(<ConversationView {...props} studioEnabled />);
  expect(screen.queryByText("Target note")).toBeNull();
  view.rerender(<ConversationView {...props} studioEnabled initialThreadId="t1" />);
  expect(await screen.findByText("Target note", { selector: ".conversation-note" })).toBeVisible();
});

it("retires an imported chat after the server has acknowledged it", async () => {
  const time = "2026-11-09T00:00:00Z";
  const chat = { id: "cccccccc-1111-4111-8111-111111111111", title: "Imported chat", status: "active", locationId: null, createdAt: time, updatedAt: time, lastMessageAt: time, accessRole: "owner", shared: false };
  writeConversationThreads(localStorage, props.scope, [{ id: "t1", title: chat.title, notes: ["Note"], actionIds: [], createdAt: time, updatedAt: time }]);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ conversations: [chat], messageCount: 1 }, { status: 201 })));
  const view = render(<ConversationView {...props} studioEnabled studioConversations={[]} />);
  fireEvent.click(await screen.findByRole("button", { name: /Import all to Kinnso/ }));
  expect(await screen.findByRole("link", { name: /Imported chat/ })).toBeVisible();
  view.rerender(<ConversationView {...props} studioEnabled studioConversations={[{ ...chat, title: "Renamed chat" }]} />);
  expect(screen.getByRole("link", { name: /Renamed chat/ })).toBeVisible();
  view.rerender(<ConversationView {...props} studioEnabled studioConversations={[]} />);
  expect(screen.queryByRole("link", { name: /Imported chat|Renamed chat/ })).toBeNull();
});
