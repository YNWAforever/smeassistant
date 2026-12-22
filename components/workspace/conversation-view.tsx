"use client";

import Link from "next/link";
import { ArrowRight, ArrowUp, FileText, Globe, ListChecks, Megaphone, MessageSquare, MessagesSquare, Paperclip, PenLine, Plug, Plus, Search, Store } from "lucide-react";
import { ConversationDocuments, ConversationConnectors } from "./conversation-resources";
import { ConversationSearch } from "./conversation-search";
import { PostDraftCoach, type ConfirmedPostDraft } from "./post-draft-coach";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { copy, type PrototypeLocale } from "@/lib/copy";
import { resourceCopy } from "@/lib/copy-conversation-resources";
import { conversationCopy } from "@/lib/copy-conversation";
import { conversationDesignCopy, type ConversationCategory } from "@/lib/copy-conversation-design";
import { studioText } from "@/lib/studio/copy";
import { importStudioConversation, importStudioConversationsBulk } from "@/lib/studio/client";
import { conversationImportsKey, hasSessionOnlyConversationImports, persistSessionConversationImports, readConversationImports, readUnimportedConversationThreads, saveConversationImports, type ConversationImports } from "@/lib/workspace/conversation-imports";
import { searchCopy } from "@/lib/copy-search-gap";
import { openConversationTool, useConversationNavigation } from "./conversation-navigation";
import { CONVERSATION_LIMITS, conversationScopeKey, mergeConversationThread, readConversationThreads, saveConfirmedPostDraft, saveConversationChanges, type ConversationSave, type ConversationScope, type LocalThread } from "@/lib/workspace/conversation-store";
import { formatDateTime } from "@/lib/workspace/format";
import type { TemplateKey } from "@/lib/workspace/templates";

/** The six entry points reference the existing workflow catalog; they never run a workflow. */
const TEMPLATE_KEYS = ["review-response", "review-request", "social-post", "gbp-post", "visibility-content", "website-basics"] as const satisfies readonly TemplateKey[];
const TEMPLATE_PRESENTATION = {
  "review-response": { icon: MessageSquare, category: "content" },
  "review-request": { icon: ListChecks, category: "start" },
  "social-post": { icon: PenLine, category: "content" },
  "gbp-post": { icon: Megaphone, category: "content" },
  "visibility-content": { icon: Search, category: "search" },
  "website-basics": { icon: FileText, category: "start" },
} as const;
export interface ConversationAction { id: string; title: string; versionId?: string }
export interface ConversationToday { open: number; drafts: number; completed: number }
export interface ConversationViewProps {
  locale: PrototypeLocale;
  timezone: string;
  workspaceSlug: string;
  workspaceName: string;
  location: string;
  locationName: string;
  scope: ConversationScope;
  initialThreadId?: string;
  actions: ConversationAction[];
  today?: ConversationToday;
  resources?: { canManage: boolean };
  connectionOutcome?: string;
  /** Persistent, model-backed Studio mode (CONVERSATION_STUDIO_ENABLED). */
  studioEnabled?: boolean;
  /**
   * Whether the current role may call the import routes (manager/owner). The
   * notes page passes `false` for viewers so the UI cannot offer an action the
   * server always rejects.
   */
  canImport?: boolean;
  /** The member's persistent Studio discussions, shown next to local threads. */
  studioConversations?: Array<{ id: string; title: string; lastMessageAt: string }>;
}

const subscribeToHydration = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

/** Hydrate before reading browser storage; remount before a new scope can show old notes. */
export function ConversationView(props: ConversationViewProps) {
  const hydrated = useSyncExternalStore(subscribeToHydration, clientSnapshot, serverSnapshot);
  return hydrated ? <ScopedConversation key={conversationScopeKey(props.scope)} {...props} /> : <p role="status">{conversationCopy[props.locale].loading}</p>;
}

function ScopedConversation({ locale, timezone, workspaceSlug, workspaceName, location, locationName, scope, initialThreadId, actions, today, resources, connectionOutcome, studioEnabled, canImport = true, studioConversations }: ConversationViewProps) {
  const t = conversationCopy[locale];
  const d = conversationDesignCopy[locale];
  const navigation = useConversationNavigation();
  const router = useRouter();
  const pathname = usePathname();
  const base = `/${locale}/owner/${workspaceSlug}`;
  // Browser-only notes live at /conversation/notes, while the canonical chat is
  // /conversation. Keep thread state on whichever surface mounted this view.
  const workbenchPath = `${base}/conversation${pathname?.endsWith("/conversation/notes") ? "/notes" : ""}`;
  const locationQuery = `location=${encodeURIComponent(location)}`;
  const [local, setLocal] = useState(() => {
    try { return readConversationThreads(window.localStorage, scope); }
    catch { return { status: "unavailable" as const, threads: [] as LocalThread[] }; }
  });
  const [selectedId, setSelectedId] = useState(initialThreadId);
  const [composer, setComposer] = useState("");
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<"unavailable" | "limit" | null>(null);
  // The latest in-memory thread list, updated synchronously so a second save
  // queued before React re-renders still carries the first change.
  const threadsRef = useRef(local.threads);
  const selectedIdRef = useRef(selectedId);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState(false);
  // The server import succeeded but this browser could not persist the
  // thread->conversation mapping. Keep the local thread and offer a retry: the
  // deterministic server id makes that retry safe.
  const [importMappingFailed, setImportMappingFailed] = useState(false);
  const [imports, setImports] = useState<ConversationImports>(() => {
    try { return readConversationImports(window.localStorage, scope, window.sessionStorage); }
    catch { return {}; }
  });
  // A mapping held only in this tab is still usable for the session; surface it
  // so the owner can retry a permanent write before closing the tab.
  const [limitedPersistence, setLimitedPersistence] = useState(() => {
    try { return hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage); }
    catch { return false; }
  });
  const [bulkImporting, setBulkImporting] = useState(false);
  const [bulkImportError, setBulkImportError] = useState(false);
  const [bulkImportMappingFailed, setBulkImportMappingFailed] = useState(false);
  const [bulkImportDone, setBulkImportDone] = useState(false);
  // Conversations this tab just imported, shown in the persistent list before
  // the next server render. Keyed by id with the server prop, so a later prop
  // refresh wins instead of duplicating the row.
  const [importedPersistent, setImportedPersistent] = useState<Array<{ id: string; title: string; lastMessageAt: string }>>([]);
  // A settle from a previous scope's import must not navigate the new branch.
  // Re-arm on setup: React StrictMode runs the effect setup → cleanup → setup
  // in development, so a cleanup-only effect would leave this false forever.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  // Another tab writes the same mapping; reflect it so this tab switches the
  // thread to "Open persistent copy" without a reload.
  useEffect(() => {
    const importsKey = conversationImportsKey(scope);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== null && event.key !== importsKey) return;
      try {
        if (mounted.current) {
          setImports(readConversationImports(window.localStorage, scope, window.sessionStorage));
          setLimitedPersistence(hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage));
        }
      } catch {
        // Storage stayed unreadable; the next visit re-reads it.
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationScopeKey(scope)]);
  // Server-first workbench: persistent discussions are primary; browser-only
  // notes stay available behind an explicit reveal (and via ?thread= links).
  const [legacyOpen, setLegacyOpen] = useState(Boolean(initialThreadId));
  const showLocal = !studioEnabled || legacyOpen;
  const [category, setCategory] = useState<ConversationCategory>("all");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const pendingIds = useRef(new Set<string>());
  // Thread state before this tab's first pending edit. Every later retry merges
  // against this same baseline, so a quota refusal followed by another tab's
  // edit and another local edit keeps both suffixes.
  const baselines = useRef(new Map<string, LocalThread | null>());
  // The last save this tab queued; imports wait for it before reading storage.
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  // Adjust before rendering changed query props, so back/forward never shows another thread.
  const [lastThreadParam, setLastThreadParam] = useState(initialThreadId);
  if (lastThreadParam !== initialThreadId) {
    setLastThreadParam(initialThreadId);
    if (initialThreadId) setLegacyOpen(true);
    if (selectedId !== initialThreadId) { setSelectedId(initialThreadId); setComposer(""); setSaved(false); }
  }
  const selected = local.threads.find(thread => thread.id === selectedId);
  const missing = selectedId !== undefined && !selected;
  const unimportedLocal = local.threads.filter(thread => !imports[thread.id]);
  const persistentId = selected ? imports[selected.id] : undefined;
  // A newer SSR row wins over this tab's optimistic row for the same id; the
  // optimistic row remains only until the server list catches up.
  const serverConversations = studioConversations ?? [];
  const serverById = new Map(serverConversations.map((entry) => [entry.id, entry]));
  const optimisticOnly = importedPersistent.filter((entry) => !serverById.has(entry.id));
  // Retire acknowledged imports so a later archive or page change cannot restore their old links.
  if (optimisticOnly.length < importedPersistent.length) setImportedPersistent(optimisticOnly);
  const persistentConversations = [...optimisticOnly, ...serverConversations];
  const actionHref = (action: ConversationAction, version = false) => `${base}/actions/${encodeURIComponent(action.id)}?${locationQuery}${version && action.versionId ? `&version=${encodeURIComponent(action.versionId)}` : ""}`;
  const publishThreads = navigation?.setThreads;
  useEffect(() => {
    publishThreads?.(local.threads.slice(0, 5).map(({ id, title }) => ({ id, title })));
    return () => publishThreads?.([]);
  }, [local.threads, publishThreads]);
  useLayoutEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);
  useEffect(() => {
    threadsRef.current = local.threads;
  }, [local.threads]);

  function selectThread(id?: string) {
    selectedIdRef.current = id;
    setSelectedId(id); setComposer(""); setSaved(false);
    router.replace(`${workbenchPath}?${locationQuery}${id ? `&thread=${encodeURIComponent(id)}` : ""}`, { scroll: false });
  }
  /**
   * Import what the owner can see, including notes whose local write failed, and
   * keep any newer notes another tab saved. The import is one-way and the local
   * copy stays, so preserving both is safe.
   */
  function pendingThreadForImport(thread: LocalThread, knownStored?: LocalThread | null): LocalThread {
    let stored = knownStored;
    if (stored === undefined) {
      try {
        const latest = readConversationThreads(window.localStorage, scope);
        stored = latest.status === "ready" ? latest.threads.find(candidate => candidate.id === thread.id) ?? null : null;
      } catch {
        stored = null;
      }
    }
    if (!stored) return thread;
    // No unsaved edit: the persisted copy is authoritative (it may be newer
    // from another tab). A pending edit is merged against its first-edit
    // baseline so neither suffix is lost.
    if (!pendingIds.current.has(thread.id)) return stored;
    return mergeConversationThread(stored, thread, baselines.current.get(thread.id) ?? null);
  }
  /**
   * Serializes this tab's saves behind `saveChain`, so a second edit queued
   * while the first lock is still settling is written against the first save's
   * acknowledged baseline instead of re-appending its notes.
   */
  async function flushPendingSaves(savedNote: boolean) {
    if (!pendingIds.current.size) return;
    const attempted = threadsRef.current.filter(thread => pendingIds.current.has(thread.id));
    const baseline = [...baselines.current.entries()]
      .filter(([id, thread]) => thread !== null && pendingIds.current.has(id))
      .map(([, thread]) => thread as LocalThread);
    let result: ConversationSave;
    try { result = await saveConversationChanges(window.localStorage, scope, attempted, baseline); }
    catch { result = { status: "unavailable" }; }
    if (result.status === "saved") {
      const mergedWhileSaving = new Map<string, LocalThread>();
      for (const thread of attempted) {
        const saved = result.threads.find(candidate => candidate.id === thread.id);
        if (!saved) continue;
        const currentThread = threadsRef.current.find(candidate => candidate.id === thread.id);
        if (currentThread === thread) {
          pendingIds.current.delete(thread.id);
          // No pending edit: keep no stale baseline. The next edit captures the
          // refreshed thread again, including any note another tab saved.
          baselines.current.delete(thread.id);
        } else if (currentThread) {
          // The thread was edited while this write was in flight. Rebase only
          // the new suffix over the persisted result, using the attempted
          // thread as the base so an interleaved foreign note cannot make the
          // first pending note appear twice.
          mergedWhileSaving.set(thread.id, mergeConversationThread(saved, currentThread, thread));
          baselines.current.set(thread.id, saved);
        }
      }
      if (mergedWhileSaving.size) threadsRef.current = threadsRef.current.map(thread => mergedWhileSaving.get(thread.id) ?? thread);
      const resultById = new Map(result.threads.map(thread => [thread.id, thread]));
      const nextThreads = threadsRef.current.map(thread => pendingIds.current.has(thread.id) ? thread : resultById.get(thread.id) ?? thread);
      for (const thread of result.threads) if (!nextThreads.some(candidate => candidate.id === thread.id)) nextThreads.push(thread);
      threadsRef.current = nextThreads;
      if (mounted.current) setLocal({ status: "ready", threads: nextThreads });
    } else if (mounted.current) {
      setLocal(previous => ({ status: result.status === "corrupt" ? "corrupt" : previous.status, threads: threadsRef.current }));
    }
    if (mounted.current) {
      setSaved(savedNote && result.status === "saved");
      setSaveError(result.status === "saved" || result.status === "corrupt" ? null : result.status === "invalid" ? "limit" : "unavailable");
    }
  }
  function persist(next: LocalThread, savedNote = false) {
    const previous = threadsRef.current;
    // Capture the pre-edit state once; every retry merges against this baseline.
    if (!baselines.current.has(next.id)) baselines.current.set(next.id, previous.find(thread => thread.id === next.id) ?? null);
    const threads = [next, ...previous.filter(thread => thread.id !== next.id)];
    threadsRef.current = threads;
    pendingIds.current.add(next.id);
    // Optimistic state keeps the composer and later edits consistent while the
    // locked merge runs; the persisted result replaces it when it arrives.
    setLocal(previousState => ({ status: previousState.status, threads }));
    const operation = saveChain.current.then(() => flushPendingSaves(savedNote));
    saveChain.current = operation.then(() => undefined, () => undefined);
  }
  function saveNote(event: FormEvent) {
    event.preventDefault();
    const note = composer.trim();
    if (!note || missing || local.status === "corrupt") return;
    if ((selected ? selected.notes.length >= CONVERSATION_LIMITS.notes : local.threads.length >= CONVERSATION_LIMITS.threads) || note.length > CONVERSATION_LIMITS.noteLength) { setSaveError("limit"); return; }
    const now = new Date().toISOString();
    const next = selected
      ? { ...selected, notes: [...selected.notes, note], updatedAt: now }
      : { id: crypto.randomUUID(), title: note.slice(0, CONVERSATION_LIMITS.titleLength), notes: [note], actionIds: [], createdAt: now, updatedAt: now };
    persist(next, true);
    setComposer("");
    if (!selected) { setSelectedId(next.id); router.replace(`${workbenchPath}?${locationQuery}&thread=${encodeURIComponent(next.id)}`, { scroll: false }); }
  }
  function linkAction(id: string) {
    if (!selected || !actions.some(action => action.id === id) || selected.actionIds.includes(id)) return;
    if (selected.actionIds.length >= CONVERSATION_LIMITS.actionIds) { setSaveError("limit"); return; }
    const next = { ...selected, actionIds: [...selected.actionIds, id], updatedAt: new Date().toISOString() };
    persist(next);
  }
  async function continueInStudio() {
    if (!selected || importing || !canImport) return;
    const threadId = selected.id;
    setImporting(true);
    setImportError(false);
    setImportMappingFailed(false);
    try {
      // A local edit may still be committing; import the same state it persisted.
      await saveChain.current;
      if (!mounted.current) return;
      const thread = threadsRef.current.find(candidate => candidate.id === threadId) ?? selected;
      // The local thread id is the server's idempotency key: a second tab or a
      // retried click resolves to the same deterministic conversation rather
      // than creating a duplicate. A mapped id is reused directly.
      const importsNow = readConversationImports(window.localStorage, scope, window.sessionStorage);
      const existing = importsNow[thread.id];
      if (existing) {
        setImports(importsNow);
        setImporting(false);
        if (selectedIdRef.current === thread.id) router.push(`${base}/conversation?chat=${encodeURIComponent(existing)}&${locationQuery}`);
        return;
      }
      const source = pendingThreadForImport(thread);
      const result = await importStudioConversation(scope.workspaceId, {
        locationId: scope.locationId === "all" ? null : scope.locationId,
        title: source.title,
        notes: source.notes,
        documentVersionIds: source.documentVersionIds,
        localThreadId: source.id,
      });
      if (!mounted.current) return;
      setImporting(false);
      if (!result.ok) {
        setImportError(true);
        return;
      }
      const saved = saveConversationImports(window.localStorage, scope, { [source.id]: result.data.id }, window.sessionStorage);
      if (!saved) {
        // The conversation exists on the server; retrying is idempotent. Stay
        // on this thread so the owner can recover the mapping when storage works.
        setImportMappingFailed(true);
        return;
      }
      setImports(saved.imports);
      setLimitedPersistence(saved.persistence === "session");
      // A late response for a thread the owner already navigated away from must
      // not steal the current selection; the mapping above still makes the
      // persistent copy reachable when they return.
      if (selectedIdRef.current !== thread.id) return;
      router.push(`${base}/conversation?chat=${encodeURIComponent(result.data.id)}&${locationQuery}`);
    } catch {
      if (mounted.current) {
        setImporting(false);
        setImportError(true);
      }
    }
  }
  async function importAllToStudio() {
    if (!studioEnabled || !canImport || bulkImporting || !unimportedLocal.length) return;
    setBulkImporting(true);
    setBulkImportError(false);
    setBulkImportMappingFailed(false);
    setBulkImportDone(false);
    try {
      // A local edit may still be committing; import the same state it persisted.
      await saveChain.current;
      if (!mounted.current) return;
      // Re-read the branch's current notes instead of importing the rendered
      // snapshot; the server derives ids from these thread ids, so a retry or
      // an overlapping tab is idempotent. Merge in-memory pending notes with
      // the persisted copy against the same first-pending-edit baseline: a
      // quota failure leaves notes visible but unpersisted, and those must be
      // imported without dropping another tab's persisted notes.
      const { threads: storedPending, imports: importsNow } = readUnimportedConversationThreads(window.localStorage, scope, window.sessionStorage);
      const storedAll = readConversationThreads(window.localStorage, scope);
      const storedById = new Map((storedAll.status === "ready" ? storedAll.threads : []).map(thread => [thread.id, thread]));
      const chosen = new Map<string, LocalThread>();
      for (const thread of threadsRef.current) {
        if (!importsNow[thread.id]) chosen.set(thread.id, pendingThreadForImport(thread, storedById.get(thread.id) ?? null));
      }
      for (const thread of storedPending) {
        if (!chosen.has(thread.id)) chosen.set(thread.id, pendingThreadForImport(thread, storedById.get(thread.id) ?? thread));
      }
      const pending = [...chosen.values()];
      if (!pending.length) {
        if (mounted.current) {
          setBulkImporting(false);
          setImports(importsNow);
          setLimitedPersistence(hasSessionOnlyConversationImports(window.localStorage, scope, window.sessionStorage));
        }
        return;
      }
      const result = await importStudioConversationsBulk(scope.workspaceId, {
        locationId: scope.locationId === "all" ? null : scope.locationId,
        threads: pending.map((thread) => ({
          title: thread.title,
          notes: thread.notes,
          documentVersionIds: thread.documentVersionIds,
          localThreadId: thread.id,
        })),
      });
      if (!mounted.current) return;
      setBulkImporting(false);
      if (!result.ok || result.data.conversations.length !== pending.length) {
        setBulkImportError(true);
        return;
      }
      const entries: ConversationImports = {};
      pending.forEach((thread, index) => {
        const conversation = result.data.conversations[index];
        if (conversation) entries[thread.id] = conversation.id;
      });
      const saved = saveConversationImports(window.localStorage, scope, entries, window.sessionStorage);
      const added = result.data.conversations.map((conversation) => ({
        id: conversation.id,
        title: conversation.title,
        lastMessageAt: conversation.lastMessageAt,
      }));
      // Publish the real server import even when the permanent mapping write
      // failed; sessionStorage still keeps the link usable in this tab.
      setImportedPersistent((current) => [...added, ...current].filter((entry, index, list) => list.findIndex((candidate) => candidate.id === entry.id) === index));
      if (!saved) {
        // Keep the local threads and offer a retry: the deterministic ids make
        // a repeated import resolve to these same conversations.
        setBulkImportMappingFailed(true);
        return;
      }
      setImports(saved.imports);
      setLimitedPersistence(saved.persistence === "session");
      setBulkImportDone(true);
    } catch {
      if (mounted.current) {
        setBulkImporting(false);
        setBulkImportError(true);
      }
    }
  }
  function citeDocument(id: string) {
    if (!selected || local.status === "corrupt" || selected.documentVersionIds?.includes(id)) return;
    if ((selected.documentVersionIds?.length ?? 0) >= 20) { setSaveError("limit"); return; }
    persist({ ...selected, documentVersionIds: [...(selected.documentVersionIds ?? []), id], updatedAt: new Date().toISOString() });
  }
  function savePostDraft(draft: ConfirmedPostDraft) {
    try {
      return saveConfirmedPostDraft(window.localStorage, scope, draft) === "saved" ? "saved" as const : "failed" as const;
    } catch {
      return "failed" as const;
    }
  }
  function retryPersistence() {
    const result = persistSessionConversationImports(window.localStorage, scope, window.sessionStorage);
    if (!result) return;
    setImports(result.imports);
    setLimitedPersistence(result.persistence === "session");
    if (result.persistence === "local") setBulkImportMappingFailed(false);
  }
  return <div className="conversation-page">
    <header className="conversation-intro">
      <span className="conversation-eyebrow">{d.eyebrow}</span><h1>{t.title}</h1><p>{t.lead}</p>
      <div className="conversation-chips">
        <span><Store aria-hidden="true" />{workspaceName}{locationName && <> · {locationName}</>}</span>
        <span><Globe aria-hidden="true" />{d.language}</span>
        {resources && <><button type="button" onClick={() => openConversationTool("conversation-documents")}><Paperclip aria-hidden="true" />{d.documents}</button><button type="button" onClick={() => openConversationTool("conversation-sources")}><Plug aria-hidden="true" />{d.sources}</button></>}
      </div>
    </header>
    {studioEnabled && <section className="conversation-studio-callout" aria-label={d.discussion}>
      <div><strong>{d.studioCalloutTitle}</strong><p>{d.studioCalloutBody}</p></div>
      <Link className="conversation-studio-entry" href={`/${locale}/owner/${workspaceSlug}/conversation?${locationQuery}`}><MessagesSquare aria-hidden="true" />{studioText(locale).header.openStudio}<ArrowRight aria-hidden="true" /></Link>
    </section>}
    {resources && connectionOutcome && <p role="status">{connectionOutcome === "ok" ? resourceCopy[locale].oauthConnected : connectionOutcome === "declined" ? resourceCopy[locale].oauthDeclined : resourceCopy[locale].oauthFailed}</p>}
    <div className="conversation-layout">
      <section className="conversation-work" aria-label={t.switchLabel}>
        {local.status === "corrupt" && <p role="alert">{t.corrupt}</p>}
        {(saveError || local.status === "unavailable") && <p role="alert">{saveError === "limit" ? t.limit : t.unavailable}</p>}
        <PostDraftCoach key={`${locale}-${conversationScopeKey(scope)}`} locale={locale} onSaveTodo={savePostDraft} />
        <section className="conversation-today" aria-label={d.today}>
          <div className="conversation-section-heading"><h2><ListChecks aria-hidden="true" />{d.today}</h2><Link href={`${base}?${locationQuery}`}>{d.fullToday}<ArrowRight aria-hidden="true" /></Link></div>
          {today ? <><dl>{([[d.open, today.open], [d.awaiting, today.drafts], [d.completed, today.completed]] as const).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl><p>{d.effort}</p></> : <p>{d.todayUnavailable}</p>}
        </section>
        {showLocal && (missing ? <p role="status">{t.missing}</p> : <>
          {selected && <section className="conversation-notes" aria-label={selected.title}>
            <header className="conversation-thread-heading"><span><MessagesSquare aria-hidden="true" />{d.local}</span><time dateTime={selected.updatedAt}>{formatDateTime(selected.updatedAt, locale, timezone)}</time><h2>{selected.title}</h2></header>
            <div className="conversation-note-stack">{selected.notes.map((note, index) => <p className="conversation-note" key={index}>{note}</p>)}</div>
            {studioEnabled && <div className="conversation-studio-bridge">
              {persistentId
                ? <Link href={`${base}/conversation?chat=${encodeURIComponent(persistentId)}&${locationQuery}`}>{d.openPersistent}<ArrowRight aria-hidden="true" /></Link>
                : canImport && <Button type="button" size="sm" onClick={() => void continueInStudio()} disabled={importing}>{importing ? d.importing : d.continueInStudio}</Button>}
              {importError && <p role="alert">{d.importFailed}</p>}
              {importMappingFailed && <p role="alert">{d.importMappingFailed}</p>}
            </div>}
            <div className="conversation-thread-links">
              <label htmlFor="conversation-action"><ListChecks aria-hidden="true" />{t.linkAction}</label>
              <select id="conversation-action" value="" onChange={event => linkAction(event.target.value)} disabled={local.status === "corrupt"}><option value="">{t.chooseAction}</option>{actions.filter(action => !selected.actionIds.includes(action.id)).map(action => <option value={action.id} key={action.id}>{action.title}</option>)}</select>
              <ul className="conversation-linked-actions">{selected.actionIds.map(id => { const action = actions.find(item => item.id === id); return <li key={id}>{action ? <><Link href={actionHref(action)}>{action.title}</Link>{action.versionId && <Link href={actionHref(action, true)}>{t.openVersion}<ArrowRight aria-hidden="true" /></Link>}</> : <span>{t.actionUnavailable}</span>}</li>; })}</ul>
            </div>
          </section>}
          <form className="conversation-composer" onSubmit={saveNote}>
            <label htmlFor="conversation-note">{t.note}</label>
            <textarea id="conversation-note" ref={composerRef} value={composer} maxLength={CONVERSATION_LIMITS.noteLength} rows={3} placeholder={t.placeholder} disabled={local.status === "corrupt"} onChange={event => { setComposer(event.target.value); setSaved(false); }} />
            <div className="conversation-composer-actions">
              {resources && <button className="conversation-attach" type="button" onClick={() => openConversationTool("conversation-documents")}><Paperclip aria-hidden="true" />{d.attach}{Boolean(selected?.documentVersionIds?.length) && <span>({selected!.documentVersionIds!.length})</span>}</button>}
              <Button type="submit" aria-label={t.save} disabled={!composer.trim() || local.status === "corrupt"}>{t.save}<ArrowUp aria-hidden="true" /></Button>
            </div>
            {saved && <p role="status">{t.saved}</p>}
          </form>
          <p className="conversation-local-note">{d.localNote}</p>
          {!selected && <section id="conversation-templates" className="conversation-template-section" aria-label={t.templates}>
            <h2>{d.templates}</h2>
            <div className="conversation-filters" role="group" aria-label={d.filters}>{(Object.keys(d.categories) as ConversationCategory[]).map(key => <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key)}>{d.categories[key]}</button>)}</div>
            <div className="conversation-templates">{TEMPLATE_KEYS.filter(key => category === "all" || TEMPLATE_PRESENTATION[key].category === category).map(key => {
              const title = copy[locale].workspace.templates[key].title, card = d.cards[key], Icon = TEMPLATE_PRESENTATION[key].icon;
              return <button type="button" key={key} aria-label={`${t.useTemplate} ${title}`} onClick={() => { setComposer(title); setSaved(false); composerRef.current?.focus(); }}><span className="conversation-template-meta"><Icon aria-hidden="true" /><span>{card.tag}</span></span><strong>{card.title}</strong><span>{card.description}</span></button>;
            })}</div>
            <p className="conversation-template-hint">{t.templateHint}</p>
          </section>}
        </>)}
        <section className="conversation-continue" aria-label={t.continueWork}>
          <div className="conversation-section-heading"><h2>{t.continueWork}</h2><Link href={`${base}/actions?${locationQuery}`}>{t.allActions}<ArrowRight aria-hidden="true" /></Link></div>
          {actions.length === 0 ? <p className="conversation-empty">{t.noActions}</p> : <ul>{actions.slice(0, 6).map(action => <li key={action.id}><span><Link href={actionHref(action)}>{action.title}</Link><small>{action.versionId ? d.savedVersion : t.openAction}</small>{studioEnabled && <Link className="conversation-discuss-link" href={`${base}/conversation?action=${encodeURIComponent(action.id)}&${locationQuery}`}>{d.discussAction}</Link>}</span>{action.versionId ? <Link className="conversation-continue-link" href={actionHref(action, true)}>{t.openVersion}<ArrowRight aria-hidden="true" /></Link> : <Link className="conversation-continue-link" href={actionHref(action)}>{d.continue}<ArrowRight aria-hidden="true" /></Link>}</li>)}</ul>}
        </section>
        {studioEnabled && <section className="conversation-threads conversation-persistent" aria-label={d.persistent}>
          <div className="conversation-section-heading"><h2>{d.persistent}</h2><div className="conversation-persistent-actions">
            <Link href={`${base}/conversation?new=1&${locationQuery}`}>{d.newPersistent}</Link>
            {canImport && unimportedLocal.length > 0 && <Button type="button" size="sm" variant="outline" onClick={() => void importAllToStudio()} disabled={bulkImporting}>{bulkImporting ? d.importingAll : `${d.importAll} (${unimportedLocal.length})`}</Button>}
            <Link href={`${base}/conversation?${locationQuery}`}>{studioText(locale).header.openStudio}</Link>
          </div></div>
          {!canImport && unimportedLocal.length > 0 && <p className="conversation-legacy-hint">{d.importRestricted}</p>}
          {limitedPersistence && <div>
            <p role="alert">{d.importLimitedStorage}</p>
            <Button type="button" size="sm" variant="outline" onClick={retryPersistence}>{d.retrySave}</Button>
          </div>}
          {bulkImportError && <p role="alert">{d.importAllFailed}</p>}
          {bulkImportMappingFailed && <p role="alert">{d.importMappingFailed}</p>}
          {bulkImportDone && <p role="status">{d.importAllDone}</p>}
          {persistentConversations.length ? <ul>{persistentConversations.map(conversation => <li key={conversation.id}><MessagesSquare aria-hidden="true" /><Link href={`${base}/conversation?chat=${encodeURIComponent(conversation.id)}&${locationQuery}`}><span>{conversation.title || studioText(locale).rail.untitled}</span><small><time dateTime={conversation.lastMessageAt}>{formatDateTime(conversation.lastMessageAt, locale, timezone)}</time></small></Link><ArrowRight aria-hidden="true" /></li>)}</ul> : <p className="conversation-empty">{d.persistentEmpty}</p>}
        </section>}
        {studioEnabled && !legacyOpen ? (
          <section id="conversation-recent" className="conversation-threads conversation-legacy" aria-label={d.legacyNotes}>
            <div className="conversation-section-heading"><h2>{d.legacyNotes} ({local.threads.length})</h2><Button type="button" variant="outline" size="sm" onClick={() => setLegacyOpen(true)}>{d.legacyNotes}</Button></div>
            <p className="conversation-legacy-hint">{d.legacyHint}</p>
          </section>
        ) : (
          <section id="conversation-recent" className="conversation-threads" aria-label={t.threads}>
            <div className="conversation-section-heading"><h2>{d.recent}</h2><Button variant="outline" onClick={() => selectThread()}><Plus aria-hidden="true" />{t.newThread}</Button></div>
            {local.threads.length === 0 ? <p className="conversation-empty">{t.empty}</p> : <ul>{local.threads.map(thread => <li key={thread.id}><MessagesSquare aria-hidden="true" /><button type="button" className={selectedId === thread.id ? "is-active" : ""} aria-label={thread.title} aria-pressed={selectedId === thread.id} onClick={() => selectThread(thread.id)}><span>{thread.title}</span><small>{d.local} · <time dateTime={thread.updatedAt}>{formatDateTime(thread.updatedAt, locale, timezone)}</time></small></button><ArrowRight aria-hidden="true" /></li>)}</ul>}
          </section>
        )}
        {resources && <section className="conversation-tools" aria-label={d.tools}>
          <h2>{d.tools}</h2><p className="conversation-tool-hint">{d.toolHint}</p>
          <details id="conversation-search" className="conversation-tool"><summary><Search aria-hidden="true" />{searchCopy[locale].title}</summary><ConversationSearch locale={locale} workspaceId={scope.workspaceId} locationId={scope.locationId} workspaceSlug={workspaceSlug} locationSlug={location} canManage={resources.canManage} /></details>
          <details id="conversation-documents" className="conversation-tool"><summary><Paperclip aria-hidden="true" />{resourceCopy[locale].documents}</summary><ConversationDocuments key={selectedId ?? "new"} locale={locale} workspaceId={scope.workspaceId} locationId={scope.locationId} canManage={resources.canManage} citedIds={selected?.documentVersionIds ?? []} canCite={Boolean(selected) && local.status !== "corrupt"} onCite={citeDocument} /></details>
          <details id="conversation-sources" className="conversation-tool"><summary><Plug aria-hidden="true" />{resourceCopy[locale].connectors}</summary><ConversationConnectors locale={locale} workspaceId={scope.workspaceId} locationId={scope.locationId} workspaceSlug={workspaceSlug} locationSlug={location} canManage={resources.canManage} /></details>
        </section>}
        <footer className="conversation-boundaries"><p className="limitation-note">{t.privacy}</p><p className="limitation-note">{t.boundary}</p></footer>
        <details className="conversation-context"><summary>{t.context}</summary><strong>{workspaceName}</strong><p>{locationName || copy[locale].shell.allLocations}</p><p>{d.contextHint}</p><div><Link href={`${base}/business?${locationQuery}`}>{t.shop}</Link><Link href={`${base}/insights?${locationQuery}`}>{t.insights}</Link><Link href={`${base}/business/integrations?${locationQuery}`}>{t.integrations}</Link></div></details>
      </section>
    </div>
  </div>;
}
