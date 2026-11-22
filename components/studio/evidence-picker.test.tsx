// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StudioEvidencePicker } from "./evidence-picker";
import type { StudioCitationRef } from "@/lib/studio/types";

const LOCATION = "11111111-1111-4111-8111-111111111111";
const DOCUMENT = "22222222-2222-4222-8222-222222222222";
const BRIEF = "33333333-3333-4333-8333-333333333333";
const UPLOADED = "55555555-5555-4555-8555-555555555555";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/conversation/documents")) {
      if (init?.method === "POST") {
        return jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201);
      }
      return jsonResponse({ versions: [{ id: DOCUMENT, title: "Shop facts.pdf", truncated: false }] });
    }
    if (url.includes("/conversation/search")) {
      return jsonResponse({ records: [
        { id: BRIEF, approvedAt: "2026-11-09T00:00:00Z", brief: { en: { title: "Review queries" } } },
        { id: "44444444-4444-4444-8444-444444444444", approvedAt: null, brief: { en: { title: "Draft brief" } } },
      ] });
    }
    return jsonResponse({});
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("StudioEvidencePicker", () => {
  it("moves removal focus to the next chip, previous chip, then Evidence", () => {
    function Picker() {
      const [selected, setSelected] = useState(["First", "Middle", "Last"].map(title => ({ source: "document" as const, documentVersionId: title, title, truncated: false })));
      return <StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected} onChange={refs => setSelected(refs.filter(ref => ref.source === "document"))} />;
    }
    render(<Picker />);
    const middle = screen.getByRole("button", { name: /Remove.*Middle/ });
    middle.focus();
    fireEvent.click(middle);
    expect(screen.getByRole("button", { name: /Remove.*Last/ })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /Remove.*Last/ }));
    expect(screen.getByRole("button", { name: /Remove.*First/ })).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: /Remove.*First/ }));
    expect(screen.getByRole("button", { name: "Evidence" })).toHaveFocus();
  });

  it("loads documents and approved briefs and reports the selected item", async () => {
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByText("Shop facts.pdf")).toBeInTheDocument();
    expect(screen.getByText("Review queries")).toBeInTheDocument();
    expect(screen.queryByText("Draft brief")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Shop facts.pdf" }));
    expect(onChange).toHaveBeenCalledWith([{ source: "document", documentVersionId: DOCUMENT, title: "Shop facts.pdf", truncated: false }]);
  });

  it("shows the selected chips, removes them and disables new items at the cap", async () => {
    const selected = Array.from({ length: 5 }, (_, index) => ({
      source: "document" as const,
      documentVersionId: `document-${index}`,
      title: `Document ${index}`,
      truncated: false,
    }));
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected} onChange={onChange} />);

    expect(screen.getByText("Document 0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remove: Document 0" }));
    expect(onChange).toHaveBeenCalledWith(selected.slice(1));

    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByText("Shop facts.pdf")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Shop facts.pdf" })).toBeDisabled();
    await waitFor(() => expect(screen.getByText(/Up to 5 items, including up to 3 search briefs/)).toBeInTheDocument());
  });

  it("cannot open until a single location is selected", () => {
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={null} selected={[]} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: /Evidence/ })).toBeDisabled();
  });

  it("uploads a text document for owners and attaches the new version", async () => {
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("Shop facts.pdf");

    const file = new File(["# Menu\n\nSoup of the day"], "menu.md", { type: "text/markdown" });
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [file] } });

    await waitFor(() => expect(onChange).toHaveBeenCalledWith([
      { source: "document", documentVersionId: UPLOADED, title: "menu.md", truncated: false },
    ]));
    expect(await screen.findByText("menu.md")).toBeInTheDocument();
    const post = fetchMock.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === "POST");
    expect(post).toBeTruthy();
    expect((post?.[1] as RequestInit).body).toBeInstanceOf(FormData);
  });

  it("rejects non-text files before uploading", async () => {
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("Shop facts.pdf");
    const callsBefore = fetchMock.mock.calls.length;

    const file = new File(["%PDF-1.7"], "menu.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a TXT, MD or CSV file.");
    expect(fetchMock.mock.calls.length).toBe(callsBefore);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not offer uploads to managers or viewers", async () => {
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("Shop facts.pdf");
    expect(screen.queryByRole("button", { name: "Upload document" })).toBeNull();
    expect(screen.queryByLabelText("Upload document")).toBeNull();
  });
});

function deferredResponse() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((done) => { resolve = done; });
  return { promise, resolve };
}

function emptyLibraryFetch(overrides: (url: string, init: RequestInit) => Response | Promise<Response> | null = () => null) {
  fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const request = init ?? {};
    const override = overrides(url, request);
    if (override) return override;
    if (url.includes("/conversation/documents")) {
      return request.method === "POST" ? jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201) : jsonResponse({ versions: [] });
    }
    if (url.includes("/conversation/search")) return jsonResponse({ records: [] });
    return jsonResponse({});
  });
}

describe("StudioEvidencePicker async evidence", () => {
  it("appends a late upload to the current selection instead of overwriting edits", async () => {
    const upload = deferredResponse();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/conversation/documents")) {
        return init?.method === "POST" ? upload.promise : jsonResponse({ versions: [] });
      }
      if (url.includes("/conversation/search")) return jsonResponse({ records: [] });
      return jsonResponse({});
    });
    const existing: StudioCitationRef = { source: "document", documentVersionId: "existing", title: "Existing", truncated: false };
    function Picker() {
      const [selected, setSelected] = useState<StudioCitationRef[]>([existing]);
      return <StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected} onChange={setSelected} canUpload />;
    }
    render(<Picker />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    await screen.findByRole("button", { name: "Uploading…" });

    // The owner removes the existing chip while the upload is still running.
    fireEvent.click(screen.getByRole("button", { name: "Remove: Existing" }));
    await act(async () => { upload.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });

    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove: Existing" })).toBeNull());
    expect(await screen.findByRole("checkbox", { name: "menu.md" })).toBeChecked();
    expect(screen.getByRole("button", { name: "Evidence (1)" })).toBeInTheDocument();
  });

  it("drops an upload completion after the picker unmounts (chat/scope switch)", async () => {
    const upload = deferredResponse();
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/conversation/documents")) return init?.method === "POST" ? upload.promise : jsonResponse({ versions: [] });
      if (url.includes("/conversation/search")) return jsonResponse({ records: [] });
      return jsonResponse({});
    });
    const onChange = vi.fn();
    const view = render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    view.unmount();
    await act(async () => { upload.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("ignores a late library response from a previous scope", async () => {
    const firstScope = deferredResponse();
    const SECOND_LOCATION = "99999999-9999-4999-8999-999999999999";
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/conversation/documents")) {
        return url.includes(SECOND_LOCATION) ? jsonResponse({ versions: [] }) : firstScope.promise;
      }
      if (url.includes("/conversation/search")) return jsonResponse({ records: [] });
      return jsonResponse({});
    });
    const view = render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(screen.getByText("Loading evidence…")).toBeInTheDocument();
    view.rerender(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={SECOND_LOCATION} selected={[]} onChange={vi.fn()} />);
    await screen.findByText("No documents or approved search briefs for this location.");
    await act(async () => { firstScope.resolve(jsonResponse({ versions: [{ id: DOCUMENT, title: "Old shop doc", truncated: false }] })); });
    await waitFor(() => expect(screen.queryByText("Old shop doc")).toBeNull());
  });

  it("shows a load failure instead of the empty state for an HTTP error", async () => {
    emptyLibraryFetch((url) => (url.includes("/conversation/documents") ? jsonResponse({ error: "unavailable" }, 503) : null));
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load evidence.");
    expect(screen.queryByText("No documents or approved search briefs for this location.")).toBeNull();
  });

  it("shows a load failure instead of the empty state for malformed JSON", async () => {
    emptyLibraryFetch((url) => (url.includes("/conversation/documents")
      ? new Response("<!doctype html><html></html>", { status: 200, headers: { "content-type": "text/html" } })
      : null));
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load evidence.");
    expect(screen.queryByText("No documents or approved search briefs for this location.")).toBeNull();
  });

  it("shows a load failure instead of the empty state for a malformed brief library", async () => {
    emptyLibraryFetch((url) => (url.includes("/conversation/search") ? jsonResponse({ not_records: [] }) : null));
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load evidence.");
    expect(screen.queryByText("No documents or approved search briefs for this location.")).toBeNull();
  });

  it("still shows the empty state when both libraries load successfully and are empty", async () => {
    emptyLibraryFetch();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByText("No documents or approved search briefs for this location.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps a failed upload out of the selection", async () => {
    emptyLibraryFetch((url, init) => (url.includes("/conversation/documents") && init.method === "POST" ? jsonResponse({ error: "unavailable" }, 500) : null));
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not upload that document.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps a malformed upload response out of the selection", async () => {
    emptyLibraryFetch((url, init) => (url.includes("/conversation/documents") && init.method === "POST" ? jsonResponse({ version: {} }, 201) : null));
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not upload that document.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("lists a completed upload but does not attach it past the five-item cap", async () => {
    const upload = deferredResponse();
    emptyLibraryFetch((url, init) => {
      if (url.includes("/conversation/documents") && init.method === "POST") return upload.promise;
      return null;
    });
    const selected = Array.from({ length: 5 }, (_, index): StudioCitationRef => ({
      source: "document",
      documentVersionId: `document-${index}`,
      title: `Document ${index}`,
      truncated: false,
    }));
    const onChange = vi.fn();
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    await act(async () => { upload.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });
    expect(await screen.findByRole("checkbox", { name: "menu.md" })).toBeDisabled();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("StudioEvidencePicker scope invalidation", () => {
  const SECOND_LOCATION = "99999999-9999-4999-8999-999999999999";

  it("aborts in-flight uploads and clears their UI when the same picker changes scope", async () => {
    const upload = deferredResponse();
    let uploadSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/conversation/documents")) {
        if (init?.method === "POST") {
          uploadSignal = init.signal as AbortSignal;
          return upload.promise;
        }
        return jsonResponse({ versions: [] });
      }
      if (url.includes("/conversation/search")) return jsonResponse({ records: [] });
      return jsonResponse({});
    });
    const onChange = vi.fn();
    const view = render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    await screen.findByRole("button", { name: "Uploading…" });

    view.rerender(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={SECOND_LOCATION} selected={[]} onChange={onChange} canUpload />);
    expect(uploadSignal?.aborted).toBe(true);
    await screen.findByText("No documents or approved search briefs for this location.");
    expect(screen.queryByRole("button", { name: "Uploading…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Upload document" })).toBeEnabled();

    await act(async () => { upload.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("invalidates an upload across A to B to A and still accepts a fresh upload in A", async () => {
    const first = deferredResponse();
    const second = deferredResponse();
    let uploads = 0;
    emptyLibraryFetch((url, init) => {
      if (url.includes("/conversation/documents") && init.method === "POST") {
        uploads += 1;
        return uploads === 1 ? first.promise : second.promise;
      }
      return null;
    });
    const onChange = vi.fn();
    const view = render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");
    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    await screen.findByRole("button", { name: "Uploading…" });

    view.rerender(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={SECOND_LOCATION} selected={[]} onChange={onChange} canUpload />);
    await screen.findByText("No documents or approved search briefs for this location.");
    view.rerender(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={onChange} canUpload />);
    await screen.findByText("No documents or approved search briefs for this location.");

    // Back at A, the aborted A upload must not reappear as "Uploading…".
    expect(screen.queryByRole("button", { name: "Uploading…" })).toBeNull();
    await act(async () => { first.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Upload document"), { target: { files: [new File(["# Menu"], "menu.md", { type: "text/markdown" })] } });
    await act(async () => { second.resolve(jsonResponse({ version: { id: UPLOADED, title: "menu.md", truncated: false } }, 201)); });
    await waitFor(() => expect(onChange).toHaveBeenCalledWith([
      { source: "document", documentVersionId: UPLOADED, title: "menu.md", truncated: false },
    ]));
  });

  it("does not keep a previously loaded empty message when a reload fails", async () => {
    let documentLoads = 0;
    emptyLibraryFetch((url) => {
      if (!url.includes("/conversation/documents")) return null;
      documentLoads += 1;
      return documentLoads === 1 ? jsonResponse({ versions: [] }) : jsonResponse({ error: "unavailable" }, 500);
    });
    render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={[]} onChange={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    await screen.findByText("No documents or approved search briefs for this location.");

    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not load evidence.");
    expect(screen.queryByText("No documents or approved search briefs for this location.")).toBeNull();
  });
});

it("stops at three search briefs while allowing a document and removal", async () => {
  const selected = ["one", "two", "three"].map(id => ({ source: "search_brief" as const, searchBriefId: id, title: id, truncated: false }));
  const onChange = vi.fn();
  const view = render(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected} onChange={onChange} />);
  fireEvent.click(screen.getByRole("button", { name: /Evidence/ }));
  expect(await screen.findByRole("checkbox", { name: "Review queries" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Shop facts.pdf" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Remove: one" }));
  expect(onChange).toHaveBeenCalledWith(selected.slice(1));
  view.rerender(<StudioEvidencePicker locale="en" workspaceId="workspace-1" locationId={LOCATION} selected={selected.slice(1)} onChange={onChange} />);
  expect(screen.getByRole("checkbox", { name: "Review queries" })).toBeEnabled();
});
