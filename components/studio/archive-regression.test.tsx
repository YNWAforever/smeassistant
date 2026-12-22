// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

const routerMock = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))

vi.mock("next/navigation", () => ({
  usePathname: () => "/en/owner/kam-man-house/conversation",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({
    ...routerMock,
    replace: (href: string, options?: { scroll?: boolean }) => {
      routerMock.replace(href, options)
      window.history.replaceState(null, "", href)
    },
  }),
}))

import { StudioView, type StudioViewProps } from "@/components/studio/studio-view"
import { studioText } from "@/lib/studio/copy"
import type { StudioContextSummary, StudioConversation, StudioMessage, StudioStreamEvent } from "@/lib/studio/types"

const t = studioText("en")
const WORKSPACE_ID = "ws-1"
const WORKSPACE_SLUG = "kam-man-house"

const activeConversation: StudioConversation = {
  id: "aaaaaaaa-1111-4111-8111-111111111111",
  title: "What should I do first?",
  status: "active",
  locationId: null,
  createdAt: "2026-11-08T09:00:00.000Z",
  updatedAt: "2026-11-08T10:00:00.000Z",
  lastMessageAt: "2026-11-08T10:00:00.000Z",
  accessRole: "owner",
  shared: false,
}

const otherConversation: StudioConversation = {
  id: "bbbbbbbb-2222-4222-8222-222222222222",
  title: "What changed since the last scan?",
  status: "active",
  locationId: null,
  createdAt: "2026-11-07T09:00:00.000Z",
  updatedAt: "2026-11-07T10:00:00.000Z",
  lastMessageAt: "2026-11-07T10:00:00.000Z",
  accessRole: "owner",
  shared: false,
}

const contextSummary: StudioContextSummary = {
  locationName: null,
  latestScan: null,
  openActions: [],
  waitingVersions: 0,
  google: null,
  pendingInputs: 0,
  brandFactCount: 0,
}

function baseProps(overrides: Partial<StudioViewProps> = {}): StudioViewProps {
  return {
    locale: "en",
    workspaceId: WORKSPACE_ID,
    workspaceName: "Kam Man House",
    workspaceSlug: WORKSPACE_SLUG,
    userId: "user-1",
    role: "owner",
    locationSlug: "all",
    locations: [
      { id: "loc-1", slug: "yik-yam", name: "Yik Yam" },
      { id: "loc-2", slug: "tin-hau", name: "Tin Hau" },
    ],
    conversations: [],
    activeConversationId: null,
    initialMessages: [],
    initialHasMore: false,
    contextSummary,
    chips: [],
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>

let fetchMock: ReturnType<typeof vi.fn>

function installFetch(handler: Handler) {
  fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => Promise.resolve(handler(String(input), init ?? {})))
  vi.stubGlobal("fetch", fetchMock)
  return fetchMock
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((done) => { resolve = done })
  return { promise, resolve }
}

const encoder = new TextEncoder()

function sseResponse(frames: ReadonlyArray<StudioStreamEvent | string>): Response {
  const chunks = frames.map((frame) => encoder.encode(`data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`))
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk)
      controller.close()
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } })
}

function userMessage(seq: number, content: string, conversationId: string): StudioMessage {
  return {
    id: `user-${seq}`,
    conversationId,
    seq,
    role: "user",
    content,
    parts: [{ kind: "text", text: content }],
    intent: null,
    createdAt: "2026-11-22T04:00:00.000Z",
  }
}

function composer() {
  return screen.getByLabelText(t.composer.label) as HTMLTextAreaElement
}

function messagesPostCall() {
  const call = fetchMock.mock.calls.find(([url, init]) => String(url).includes("/messages") && (init as RequestInit | undefined)?.method === "POST")
  expect(call).toBeDefined()
  return { url: String(call![0]), body: JSON.parse(String((call![1] as RequestInit).body)) as Record<string, unknown> }
}

function archived(conversation: StudioConversation): StudioConversation {
  return { ...conversation, status: "archived" }
}

function rail() {
  return within(screen.getByRole("complementary", { name: t.rail.listLabel }))
}

function archiveButton(title: string) {
  return rail().queryByRole("button", { name: `${t.rail.archive}: ${title}` }) ?? screen.queryByRole("button", { name: `${t.rail.archive}: ${title}` })
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", vi.fn((media: string) => ({
    media,
    matches: false,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })))
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  window.history.replaceState(null, "", "/")
})

it("removes a successfully archived row from the ordinary rail", async () => {
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") {
      return jsonResponse({ conversation: archived(otherConversation) })
    }
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)
  expect(archiveButton(otherConversation.title)).toBeInTheDocument()

  fireEvent.click(archiveButton(otherConversation.title)!)

  await waitFor(() => expect(archiveButton(otherConversation.title)).toBeNull())
  // Only the archived row disappears; the active conversation still has its row.
  expect(rail().getByRole("button", { name: activeConversation.title })).toBeInTheDocument()
  expect(archiveButton(activeConversation.title)).toBeInTheDocument()
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining(`/api/studio/conversations/${otherConversation.id}`),
    expect.objectContaining({ method: "PATCH" }),
  )
})

it("keeps a refused archive listed instead of hiding the row optimistically", async () => {
  installFetch(() => jsonResponse({ error: "unavailable" }, 500))
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(otherConversation.title)!)

  await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument())
  expect(archiveButton(otherConversation.title)).toBeInTheDocument()
})

it("hides the Archive action on the selected archived conversation immediately", async () => {
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") {
      return jsonResponse({ conversation: archived(activeConversation) })
    }
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(activeConversation.title)!)

  await waitFor(() => expect(screen.getByText(t.notices.archived)).toBeInTheDocument())
  // The on-screen conversation keeps its row (and access role) so the bookmarked
  // `?chat=` URL still opens it read-only, but it no longer offers Archive again.
  expect(rail().getByRole("button", { name: activeConversation.title })).toBeInTheDocument()
  expect(archiveButton(activeConversation.title)).toBeNull()
  expect(screen.getByLabelText(t.composer.label)).toBeDisabled()
  // The other, still-active row keeps its Archive action.
  expect(archiveButton(otherConversation.title)).toBeInTheDocument()
})

it("drops the cached archived row after starting a new chat", async () => {
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") {
      return jsonResponse({ conversation: archived(activeConversation) })
    }
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(activeConversation.title)!)
  await waitFor(() => expect(screen.getByText(t.notices.archived)).toBeInTheDocument())

  fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])

  await waitFor(() => expect(rail().queryByRole("button", { name: activeConversation.title })).toBeNull())
  expect(archiveButton(activeConversation.title)).toBeNull()
  // The still-active conversation remains in the rail.
  expect(rail().getByRole("button", { name: otherConversation.title })).toBeInTheDocument()
})

it("drops the cached archived row after switching to another conversation", async () => {
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") {
      return jsonResponse({ conversation: archived(activeConversation) })
    }
    if (url.includes(`/api/studio/conversations/${otherConversation.id}`) && (init.method ?? "GET") === "GET") {
      return jsonResponse({ conversation: otherConversation, messages: [], hasMore: false })
    }
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(activeConversation.title)!)
  await waitFor(() => expect(screen.getByText(t.notices.archived)).toBeInTheDocument())

  fireEvent.click(rail().getByRole("button", { name: otherConversation.title }))

  await waitFor(() => expect(rail().queryByRole("button", { name: activeConversation.title })).toBeNull())
  expect(rail().getByRole("button", { name: otherConversation.title })).toHaveAttribute("aria-current", "page")
})

it("does not resurrect an archived non-active row when a late archive succeeds after a new chat", async () => {
  const pending = deferredResponse()
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") return pending.promise
    return jsonResponse({ conversations: [] })
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(otherConversation.title)!)
  // The owner navigates away while the PATCH is still in flight.
  fireEvent.click(screen.getAllByRole("button", { name: t.header.newChat })[0])

  await act(async () => { pending.resolve(jsonResponse({ conversation: archived(otherConversation) })) })

  await waitFor(() => expect(rail().queryByRole("button", { name: otherConversation.title })).toBeNull())
  expect(screen.queryByRole("alert")).toBeNull()
})

it("does not let a stale list read re-add a row archived earlier in the mount", async () => {
  let listReads = 0
  installFetch((url, init) => {
    if (url.includes("/api/studio/conversations/") && init.method === "PATCH") {
      return jsonResponse({ conversation: archived(otherConversation) })
    }
    if (url.includes("/api/studio/conversations?") || (url.includes("/api/studio/conversations") && (init.method ?? "GET") === "GET")) {
      listReads += 1
      // The first list read happens after the archive settled and still shows the
      // pre-archive snapshot (the row as active) because the server response was
      // produced before the PATCH committed.
      return jsonResponse({ conversations: [activeConversation, otherConversation] })
    }
    return jsonResponse({})
  })
  render(<StudioView {...baseProps({ conversations: [activeConversation, otherConversation], activeConversationId: activeConversation.id })} />)

  fireEvent.click(archiveButton(otherConversation.title)!)
  await waitFor(() => expect(archiveButton(otherConversation.title)).toBeNull())

  fireEvent.change(screen.getByRole("combobox", { name: t.context.location }), { target: { value: "tin-hau" } })

  await waitFor(() => expect(rail().getByRole("button", { name: activeConversation.title })).toBeInTheDocument())
  expect(listReads).toBeGreaterThan(0)
  expect(rail().queryByRole("button", { name: otherConversation.title })).toBeNull()
})

it("keeps the selected archived chat locked when a late sidebar refresh returns", async () => {
  const pendingList = deferredResponse();
  const scoped: StudioConversation = {
    ...activeConversation,
    id: "cccccccc-3333-4333-8333-333333333333",
    title: "Tin Hau thread",
    locationId: "loc-2",
  };
  installFetch((url, init) => {
    const method = init.method ?? "GET";
    if (url.includes(`/api/studio/conversations/${scoped.id}`) && method === "PATCH") {
      return jsonResponse({ conversation: archived(scoped) });
    }
    if (url.includes(`/api/studio/conversations/${scoped.id}`)) {
      return jsonResponse({ conversation: scoped, messages: [], hasMore: false });
    }
    if (url.includes("/api/studio/conversations?")) return pendingList.promise;
    return jsonResponse({ conversations: [] });
  });
  render(<StudioView {...baseProps({ locationSlug: "all", conversations: [scoped, otherConversation], activeConversationId: null })} />);

  // Selecting a branch chat adopts its shop and starts the shop's list refresh.
  fireEvent.click(rail().getByRole("button", { name: scoped.title }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("tin-hau"));

  // Archive it while that refresh is still in flight.
  fireEvent.click(archiveButton(scoped.title)!);
  await waitFor(() => expect(screen.getByText(t.notices.archived)).toBeInTheDocument());
  expect(screen.getByLabelText(t.composer.label)).toBeDisabled();

  // The stale list response still shows the row as active; it must not replace
  // the archived row and unlock the composer.
  await act(async () => { pendingList.resolve(jsonResponse({ conversations: [scoped, otherConversation] })) });

  await waitFor(() => expect(screen.getByLabelText(t.composer.label)).toBeDisabled());
  expect(screen.getByText(t.notices.archived)).toBeInTheDocument();
  expect(rail().getByRole("button", { name: scoped.title })).toBeInTheDocument();
});

it("opens a workspace-wide chat in the all-locations scope for the picker, URL, refresh and send", async () => {
  const wide: StudioConversation = {
    ...otherConversation,
    id: "dddddddd-4444-4444-8444-444444444444",
    title: "Workspace thread",
    locationId: null,
  };
  const listUrls: string[] = [];
  installFetch((url, init) => {
    const method = init.method ?? "GET";
    if (url.includes("/messages") && method === "POST") {
      return sseResponse([
        { type: "status", stage: "reading" },
        { type: "user", message: userMessage(1, "Hello there", wide.id) },
        { type: "done" },
      ]);
    }
    if (url.includes(`/api/studio/conversations/${wide.id}`)) {
      return jsonResponse({ conversation: wide, messages: [], hasMore: false });
    }
    if (url.includes("/api/studio/conversations?")) {
      listUrls.push(url);
      return jsonResponse({ conversations: [wide] });
    }
    return jsonResponse({ conversations: [] });
  });
  const view = render(<StudioView {...baseProps({ locationSlug: "yik-yam", conversations: [wide], activeConversationId: null })} />);

  fireEvent.click(rail().getByRole("button", { name: wide.title }));

  await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("all"));
  const url = new URL(window.location.href);
  expect(url.searchParams.get("location")).toBe("all");
  expect(url.searchParams.get("chat")).toBe(wide.id);
  expect(routerMock.replace).toHaveBeenCalledWith(expect.stringContaining(`chat=${wide.id}`), { scroll: false });
  // The workspace-wide scope reads the all-locations list, not the old shop's.
  expect(new URL(listUrls[listUrls.length - 1]!, "http://localhost").searchParams.has("locationId")).toBe(false);

  // Next replaces the route and delivers fresh server props before a send is enabled.
  view.rerender(<StudioView {...baseProps({ locationSlug: "all", conversations: [wide], activeConversationId: wide.id })} />);
  fireEvent.change(composer(), { target: { value: "Which shop needs attention?" } });
  fireEvent.click(screen.getByRole("button", { name: t.composer.send }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => String(request).includes("/messages"))).toBe(true));
  expect(messagesPostCall().body.locationId).toBeUndefined();
  expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("all");
});

it("returns a workspace-wide selection to the branch scope when another shop's chat is selected", async () => {
  const wide: StudioConversation = {
    ...otherConversation,
    id: "eeeeeeee-5555-4555-8555-555555555555",
    title: "Workspace thread",
    locationId: null,
  };
  const scoped: StudioConversation = {
    ...activeConversation,
    id: "ffffffff-6666-4666-8666-666666666666",
    title: "Yik Yam thread",
    locationId: "loc-1",
  };
  const listUrls: string[] = [];
  installFetch((url, init) => {
    if (url.includes("/messages") && (init.method ?? "GET") === "POST") return sseResponse([{ type: "done" }]);
    if (url.includes(`/api/studio/conversations/${wide.id}`)) {
      return jsonResponse({ conversation: wide, messages: [], hasMore: false });
    }
    if (url.includes(`/api/studio/conversations/${scoped.id}`)) {
      return jsonResponse({ conversation: scoped, messages: [], hasMore: false });
    }
    if (url.includes("/api/studio/conversations?")) {
      listUrls.push(url);
      return jsonResponse({ conversations: [wide, scoped] });
    }
    return jsonResponse({ conversations: [] });
  });
  render(<StudioView {...baseProps({ locationSlug: "all", conversations: [wide, scoped], activeConversationId: null })} />);

  fireEvent.click(rail().getByRole("button", { name: wide.title }));
  await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("all"));
  fireEvent.click(rail().getByRole("button", { name: scoped.title }));

  await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("yik-yam"));
  expect(new URL(window.location.href).searchParams.get("location")).toBe("yik-yam");
  expect(new URL(window.location.href).searchParams.get("chat")).toBe(scoped.id);
  const lastList = new URL(listUrls[listUrls.length - 1]!, "http://localhost");
  expect(lastList.searchParams.get("locationId")).toBe("loc-1");
});

it("creates and sends a workspace-wide chat without a shop id", async () => {
  const wide: StudioConversation = {
    ...otherConversation,
    id: "12121212-7777-4777-8777-777777777777",
    title: "",
    locationId: null,
  };
  installFetch((url, init) => {
    const method = init.method ?? "GET";
    if (url.includes("/messages") && method === "POST") {
      return sseResponse([
        { type: "status", stage: "reading" },
        { type: "user", message: userMessage(1, "What changed?", wide.id) },
        { type: "done" },
      ]);
    }
    if (url.endsWith("/api/studio/conversations") && method === "POST") {
      return jsonResponse({ conversation: wide }, 201);
    }
    if (url.includes("/api/studio/conversations?")) return jsonResponse({ conversations: [] });
    return jsonResponse({ conversations: [] });
  });
  render(<StudioView {...baseProps({ locationSlug: "all", conversations: [], activeConversationId: null })} />);

  fireEvent.change(composer(), { target: { value: "What changed?" } });
  fireEvent.click(screen.getByRole("button", { name: t.composer.send }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => String(request).includes("/messages"))).toBe(true));
  const createCall = fetchMock.mock.calls.find(([request, init]) => String(request).endsWith("/api/studio/conversations") && (init as RequestInit | undefined)?.method === "POST");
  expect(createCall).toBeDefined();
  const createBody = JSON.parse(String((createCall![1] as RequestInit).body)) as Record<string, unknown>;
  expect(createBody.locationId).toBeUndefined();
  expect(messagesPostCall().body.locationId).toBeUndefined();
});

it("canonicalises a stale shop location on an explicit conversation bookmark", async () => {
  installFetch(() => jsonResponse({ conversations: [] }));
  const wide: StudioConversation = {
    ...otherConversation,
    id: "abababab-1212-4121-8121-121212121212",
    title: "Workspace-wide bookmark",
    locationId: null,
  };
  window.history.replaceState(null, "", `/?chat=${wide.id}&location=yik-yam&from=studio#thread`);
  render(<StudioView {...baseProps({ locationSlug: "all", conversations: [wide], activeConversationId: wide.id })} />);

  await waitFor(() => {
    const url = new URL(window.location.href);
    expect(url.searchParams.get("location")).toBe("all");
    expect(url.searchParams.get("chat")).toBe(wide.id);
    expect(url.searchParams.get("from")).toBe("studio");
    expect(url.hash).toBe("#thread");
  });
});

it("leaves a bookmark without a location parameter as it was", async () => {
  installFetch(() => jsonResponse({ conversations: [] }));
  const scoped: StudioConversation = {
    ...activeConversation,
    id: "cdcdcdcd-1313-4131-8131-131313131313",
    title: "Shop bookmark",
    locationId: "loc-2",
  };
  window.history.replaceState(null, "", `/?chat=${scoped.id}&from=studio`);
  render(<StudioView {...baseProps({ locationSlug: "tin-hau", conversations: [scoped], activeConversationId: scoped.id })} />);

  await waitFor(() => expect(new URL(window.location.href).searchParams.get("chat")).toBe(scoped.id));
  const url = new URL(window.location.href);
  expect(url.searchParams.has("location")).toBe(false);
  expect(url.searchParams.get("from")).toBe("studio");
});

it("sends and scopes evidence from the active conversation when the initial prop disagrees", async () => {
  const wide: StudioConversation = {
    ...otherConversation,
    id: "efefefef-1414-4141-8141-141414141414",
    title: "Workspace-wide thread",
    locationId: null,
  };
  installFetch((url, init) => {
    if (url.includes("/messages") && (init.method ?? "GET") === "POST") {
      return sseResponse([
        { type: "status", stage: "reading" },
        { type: "user", message: userMessage(1, "What changed?", wide.id) },
        { type: "done" },
      ]);
    }
    return jsonResponse({ conversations: [] });
  });
  window.history.replaceState(null, "", `/?chat=${wide.id}`);
  render(<StudioView {...baseProps({ locationSlug: "yik-yam", conversations: [wide], activeConversationId: wide.id })} />);

  // The picker already reflects the thread, and the evidence picker is scoped
  // to the thread's null (all-locations) scope rather than the stale shop prop.
  expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("all");
  expect(screen.getByRole("button", { name: new RegExp(t.evidence.title) })).toBeDisabled();

  fireEvent.change(composer(), { target: { value: "What changed?" } });
  fireEvent.click(screen.getByRole("button", { name: t.composer.send }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => String(request).includes("/messages"))).toBe(true));
  expect(messagesPostCall().body.locationId).toBeUndefined();
});

it("adopts the scope returned by a new conversation before sending its first turn", async () => {
  const wide: StudioConversation = {
    ...otherConversation,
    id: "f0f0f0f0-1515-4151-8151-151515151515",
    title: "Server placed this workspace-wide",
    locationId: null,
  };
  const listUrls: string[] = [];
  installFetch((url, init) => {
    const method = init.method ?? "GET";
    if (url.includes("/messages") && method === "POST") {
      return sseResponse([
        { type: "status", stage: "reading" },
        { type: "user", message: userMessage(1, "First question", wide.id) },
        { type: "done" },
      ]);
    }
    if (url.endsWith("/api/studio/conversations") && method === "POST") {
      return jsonResponse({ conversation: wide }, 201);
    }
    if (url.includes("/api/studio/conversations?")) {
      listUrls.push(url);
      return jsonResponse({ conversations: [] });
    }
    return jsonResponse({ conversations: [] });
  });
  window.history.replaceState(null, "", "/?location=yik-yam");
  render(<StudioView {...baseProps({ locationSlug: "yik-yam", conversations: [], activeConversationId: null })} />);

  fireEvent.change(composer(), { target: { value: "First question" } });
  fireEvent.click(screen.getByRole("button", { name: t.composer.send }));

  await waitFor(() => expect(fetchMock.mock.calls.some(([request]) => String(request).includes("/messages"))).toBe(true));
  await waitFor(() => expect(screen.getByRole("combobox", { name: t.context.location })).toHaveValue("all"));
  const url = new URL(window.location.href);
  expect(url.searchParams.get("location")).toBe("all");
  expect(url.searchParams.get("chat")).toBe(wide.id);
  expect(new URL(listUrls[listUrls.length - 1]!, "http://localhost").searchParams.has("locationId")).toBe(false);
  expect(messagesPostCall().body.locationId).toBeUndefined();
});
