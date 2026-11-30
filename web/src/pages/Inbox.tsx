import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api, fileUrl, thumbUrl } from "../api";
import { ComponentDots } from "../components/Chip";
import { defsFor, display, DraftEditor, rankMatches, type ValueMark } from "../components/DraftEditor";
import { DateInput, quietClass } from "../components/FieldInputs";
import { Icon } from "../components/Icon";
import { scanGap, type MergeDoc, type MergePageRef } from "../components/mergeGap";
import { Preview, STATUS_LABEL } from "../components/Preview";
import { cx } from "../cx";
import { useAppData } from "../data";
import { ACTIVE, effectsOf, fileLabel, triage, type Group, type Triage } from "../inboxTriage";
import { provenance } from "../provenance";
import ui from "../ui.module.css";
import styles from "./Inbox.module.css";
import type { ComponentDef, DocumentDetail, DocumentSummary, Draft, DraftValue, ObjectDetail, ObjectSummary } from "../types";

/** PDF.js is large: the merge view loads it only when opened. */
const MergeView = lazy(() => import("../components/MergeView"));

/** Another inbox document scanned this close to one is offered as part of it. */
const SUGGEST_MINUTES = 5;
const DISMISSED_KEY = "docket.mergeDismissed";
function loadDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? "[]") as string[]); } catch { return new Set(); }
}
const pairKey = (a: string, b: string) => [a, b].sort().join(":");

/** Another copy of an inbox document, as the AI saw it (a photo and a scan of one receipt). */
interface Copy {
  id: string;
  title: string;
  reason: string;
  filed: boolean;
  addedAt?: string;
  hasThumb: boolean;
}

/**
 * Copies of this document the AI found, from either side: its own analysis
 * (which also sees filed documents) or another inbox document's. Not ones
 * answered "Not the same", and only documents still outside the trash.
 */
function copiesOf(items: DocumentSummary[], id: string, dismissed: Set<string>): Copy[] {
  const me = items.find((i) => i.id === id);
  if (!me || me.status !== "inbox") return [];
  const out = new Map<string, Copy>();
  for (const r of me.proposed?.related ?? []) {
    if (r.kind !== "same_as" || dismissed.has(pairKey(id, r.id))) continue;
    const other = items.find((i) => i.id === r.id);
    if (!other && !r.filed) continue; // an inbox copy that was filed, deleted or merged since
    out.set(r.id, { id: r.id, title: other?.proposed?.title ?? r.title ?? "another document", reason: r.reason, filed: !other, addedAt: other?.addedAt, hasThumb: other?.hasThumb ?? true });
  }
  for (const other of items) {
    if (other.id === id || other.status !== "inbox" || out.has(other.id) || dismissed.has(pairKey(id, other.id))) continue;
    const r = other.proposed?.related?.find((x) => x.id === id && x.kind === "same_as");
    if (r) out.set(other.id, { id: other.id, title: other.proposed?.title ?? other.title, reason: r.reason, filed: false, addedAt: other.addedAt, hasThumb: other.hasThumb });
  }
  return [...out.values()];
}

/** Documents that can be filed: reviewed proposals, and failed ones filed by hand. */
const FILEABLE = ["inbox", "failed"];
const GROUPS: Array<{ id: Group; label: string }> = [
  { id: "needs", label: "Needs you" },
  { id: "ready", label: "Ready" },
  { id: "processing", label: "Processing" },
  { id: "failed", label: "Couldn’t read" },
];

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const empty = (v: unknown) => v === null || v === undefined || v === "";

/** Typing in a field shouldn't trigger list shortcuts. */
const isTyping = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));


/** Values that changed between two drafts, by marker path ("c0.paid", "title", "date"), with the old value. */
function changedPaths(before: Draft, after: Draft): Map<string, DraftValue> {
  const out = new Map<string, DraftValue>();
  if (before.title !== after.title) out.set("title", before.title);
  if (before.documentDate !== after.documentDate) out.set("date", before.documentDate);
  after.components.forEach((c, i) => {
    const old = before.components[i]?.component === c.component ? before.components[i].values : {};
    for (const [k, v] of Object.entries(c.values)) if (!same(old[k] ?? null, v ?? null)) out.set(`c${i}.${k}`, old[k] ?? null);
  });
  return out;
}

export function InboxPage() {
  const { id: routeId } = useParams();
  const navigate = useNavigate();
  const { catalog, objects, refresh, toast, status, docsVersion, live } = useAppData();
  const [items, setItems] = useState<DocumentSummary[]>([]);
  const [doc, setDoc] = useState<DocumentDetail | null>(null);
  const [draft, setDraftState] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [revising, setRevising] = useState(false);
  /** Strings to highlight in the preview: the value being pointed at. */
  const [locate, setLocate] = useState<string[] | null>(null);
  /** Phones: the preview opened full screen. */
  const [previewOpen, setPreviewOpen] = useState(false);
  /** Phones: the change request sheet. */
  const [asking, setAsking] = useState(false);
  /**
   * Edits in progress, by document id. Switching documents keeps them, so
   * looking at another document never throws work away.
   */
  const edits = useRef(new Map<string, Draft>());
  /** Values the AI's last revision changed, per document, with what they were. */
  const revised = useRef(new Map<string, Map<string, DraftValue>>());
  /** "No, create a new one" answers to look-alike questions, as "docId:tempId". */
  const dismissed = useRef(new Set<string>());
  /** Merge with…: the document merged into and the others ticked to begin with. */
  const [merging, setMerging] = useState<{ into: string; initial: string[] } | null>(null);
  /** "Not related" and "Not the same" answers to merge and copy suggestions, as sorted id pairs. */
  const notRelated = useRef(loadDismissed());
  /** Bumped to reload the open document when its file changed without a status change (a merge undone). */
  const [reloadKey, setReloadKey] = useState(0);
  const [version, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);

  const baseline = (d: DocumentDetail): Draft => d.proposal?.draft ?? d.current;

  const setDraft = (next: Draft) => {
    setDraftState(next);
    if (!doc) return;
    if (same(next, baseline(doc))) edits.current.delete(doc.id);
    else edits.current.set(doc.id, next);
    bump();
  };

  const forget = (id: string) => {
    edits.current.delete(id);
    revised.current.delete(id);
    bump();
  };

  const dirty = !!doc && edits.current.has(doc.id);

  const loadList = useCallback(async () => {
    const res = await api.searchDocuments({ status: ["inbox", "failed", ...ACTIVE], sort: "added", limit: 200 });
    setItems(res.items);
    return res.items;
  }, []);

  // The server pushes an event when a document is consumed, processed or filed
  // (see data.tsx); reload the list each time.
  useEffect(() => {
    loadList().catch((e) => toast((e as Error).message, "error"));
  }, [docsVersion, loadList, toast]);

  // Fallback while the live stream is down (server restarting, a proxy that
  // won't pass it): poll, quickly while something is being processed. A failed
  // load is retried rather than ending the polling.
  useEffect(() => {
    if (live) return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let delay = 15000;
      try {
        const list = await loadList();
        if (list.some((i) => ACTIVE.includes(i.status))) delay = 2500;
      } catch { /* the stream or the next tick will catch up */ }
      if (!stop) timer = setTimeout(tick, delay);
    };
    timer = setTimeout(tick, 2500);
    return () => { stop = true; clearTimeout(timer); };
  }, [live, loadList]);

  // Closing the tab with unfiled edits asks first.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (edits.current.size) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  /** Each document's group, questions, key values and effects, from its edits or its proposal. */
  const triaged = useMemo(() => {
    const m = new Map<string, Triage>();
    for (const i of items) {
      const d = edits.current.get(i.id) ?? i.proposed?.draft;
      const t = triage(i, d, catalog, objects, (t) => dismissed.current.has(`${i.id}:${t}`));
      const copies = copiesOf(items, i.id, notRelated.current);
      if (copies.length && t.group === "ready") t.group = "needs";
      if (copies.length) t.questions = [copies[0].filed ? "Already filed?" : "Two copies in the inbox?", ...t.questions];
      m.set(i.id, t);
    }
    return m;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, catalog, objects, draft, version]);

  const grouped = useMemo(() => GROUPS.map((g) => ({ ...g, items: items.filter((i) => triaged.get(i.id)?.group === g.id) })), [items, triaged]);
  /** Review order: what needs you, then what's ready, then what couldn't be read. */
  const reviewable = useMemo(
    () => ["needs", "ready", "failed"].flatMap((g) => grouped.find((x) => x.id === g)!.items).filter((i) => FILEABLE.includes(i.status)),
    [grouped],
  );

  const selected = items.find((i) => i.id === routeId) ?? (routeId ? undefined : reviewable[0]);
  const selectedId = selected?.id ?? routeId;
  const selectedStatus = selected?.status;

  // (Re)load the detail when the selection changes or its processing finishes.
  useEffect(() => {
    if (!selectedId) { setDoc(null); setDraftState(null); return; }
    let cancelled = false;
    api.getDocument(selectedId).then((d) => {
      if (cancelled) return;
      setDoc(d);
      // The server re-checked the proposal against what was filed since; the list row follows it.
      if (d.status === "inbox" && d.proposal) {
        const draft = d.proposal.draft;
        setItems((list) => list.map((i) => (i.id === d.id && i.proposed ? { ...i, proposed: { ...i.proposed, draft } } : i)));
      }
      // Edits made earlier win over the stored proposal, unless processing replaced it.
      const kept = ACTIVE.includes(d.status) ? undefined : edits.current.get(d.id);
      if (!kept) edits.current.delete(d.id);
      setDraftState(structuredClone(kept ?? baseline(d)));
    }).catch((e) => toast(e.message, "error"));
    return () => { cancelled = true; };
  }, [selectedId, selectedStatus, reloadKey, toast]);

  // A half-written suggestion, a highlight and an open preview belong to the document they were for.
  useEffect(() => { setFeedback(""); setLocate(null); setPreviewOpen(false); setAsking(false); }, [selectedId]);

  /** Asks before an action that replaces the edits made to this document. */
  const discardOk = (what: string) => !dirty || confirm(`${what} replaces the changes you made to this document. Continue?`);

  /** Sends the draft as currently edited plus the suggestion; the AI's revision replaces the draft, and what it changed is marked. */
  const revise = async () => {
    if (!doc || !draft || feedback.trim().length < 2) return;
    setRevising(true);
    try {
      const before = draft;
      const proposal = await api.revise(doc.id, draft, feedback.trim());
      setDoc({ ...doc, proposal, error: null });
      setDraftState(structuredClone(proposal.draft));
      edits.current.delete(doc.id);
      revised.current.set(doc.id, changedPaths(before, proposal.draft));
      bump();
      setFeedback("");
      setAsking(false);
      const n = revised.current.get(doc.id)!.size;
      toast(n ? `The AI changed ${n} value${n === 1 ? "" : "s"}; they're marked “rev”.` : "The AI didn't change any values.");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setRevising(false);
    }
  };

  /** The owner picked an existing object for a proposed new one; the server merges the details. */
  const sameAs = async (tempId: string, objectId: string) => {
    if (!draft) return;
    try {
      const r = await api.reconcile(draft, { [tempId]: objectId });
      setDraft(r.draft);
      r.notes.forEach((n) => toast(n));
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  /** Moves through the reviewable documents; wraps around. */
  const step = (dir: 1 | -1, skipSelf = false) => {
    const list = skipSelf ? reviewable.filter((i) => i.id !== selectedId) : reviewable;
    if (!list.length) return navigate("/");
    const idx = reviewable.findIndex((i) => i.id === selectedId);
    if (skipSelf) {
      // The current one is going away: take the one that was after it.
      const after = reviewable.slice(idx + 1).concat(reviewable.slice(0, Math.max(idx, 0))).find((i) => i.id !== selectedId);
      return navigate(`/inbox/${(after ?? list[0]).id}`);
    }
    const next = reviewable[(idx + dir + reviewable.length) % reviewable.length];
    navigate(`/inbox/${next.id}`);
  };

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await fn();
      if (done) toast(done);
      await Promise.all([loadList(), refresh()]);
      return true;
    } catch (e) {
      toast((e as Error).message, "error");
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** Quick rotate from the preview: saves at once (the review in progress is kept), with Undo. */
  const rotatePage = async (page: number, turn: 90 | 270) => {
    if (!doc) return;
    const id = doc.id;
    const ops = (rotate: 90 | 270) => Array.from({ length: doc.pageCount ?? 1 }, (_, i) => (i + 1 === page ? { from: i + 1, rotate } : { from: i + 1 }));
    // Only the file and its text change; the draft being reviewed stays.
    const reload = async () => {
      const d = await api.getDocument(id);
      setDoc((cur) => (cur && cur.id === id ? { ...cur, content: d.content, pageCount: d.pageCount, fileVersion: d.fileVersion, pagesEdited: d.pagesEdited } : cur));
    };
    toast(`Rotating page ${page}, then reading its text…`);
    if (!(await act(() => api.editPages(id, ops(turn))))) return;
    await reload();
    toast(`Page ${page} rotated ${turn === 90 ? "right" : "left"}.`, "info", {
      label: "Undo",
      run: async () => { await api.editPages(id, ops(turn === 90 ? 270 : 90)); await reload(); },
    });
  };
  const pageTools = doc && doc.hasArchive && doc.status === "inbox"
    ? {
      onRotatePage: rotatePage,
      onEditPages: () => { if (discardOk("Editing the pages")) navigate(`/documents/${doc.id}?pages=edit&back=inbox`); },
      busy,
    }
    : undefined;

  /** Proposed new objects that look like ones you have: filing waits until each is answered. */
  const decisions = doc && draft && FILEABLE.includes(doc.status)
    ? draft.newObjects
      .map((o) => ({ o, best: rankMatches(o, objects).likely[0] }))
      .filter((x) => x.best && !dismissed.current.has(`${doc.id}:${x.o.tempId}`))
    : [];
  const copies = doc && doc.status === "inbox" ? copiesOf(items, doc.id, notRelated.current) : [];
  const unanswered = decisions.length > 0 || copies.length > 0;
  const canFile = !!doc && !!draft && FILEABLE.includes(doc.status) && !busy && !revising && !unanswered;

  const file = async () => {
    if (!doc || !draft || !canFile) return;
    const id = doc.id;
    if (await act(() => api.saveDocument(id, draft, true))) {
      forget(id);
      step(1, true);
      toast("Filed", "info", {
        label: "Undo",
        run: async () => {
          await api.unfileDocument(id);
          await Promise.all([loadList(), refresh()]);
          navigate(`/inbox/${id}`);
        },
      });
    }
  };

  const reanalyze = async (ocr: boolean) => {
    if (!doc || !discardOk(ocr ? "Redoing OCR" : "Re-running AI")) return;
    const id = doc.id;
    if (await act(() => api.reanalyze(id, ocr), ocr ? "Re-running OCR and AI…" : "Re-running AI…")) forget(id);
  };

  /** Keeps the open document and moves another inbox copy of it to the trash. */
  const trashCopy = async (c: Copy) => {
    if (await act(() => api.deleteDocument(c.id))) {
      forget(c.id);
      toast(`Moved “${c.title}” to the trash`, "info", {
        label: "Undo",
        run: async () => {
          await api.restoreDocument(c.id);
          await loadList();
        },
      });
    }
  };

  const remove = async () => {
    if (!doc) return;
    const id = doc.id;
    if (await act(() => api.deleteDocument(id))) {
      forget(id);
      step(1, true);
      toast("Moved to the trash", "info", {
        label: "Undo",
        run: async () => {
          await api.restoreDocument(id);
          await Promise.all([loadList(), refresh()]);
          navigate(`/inbox/${id}`);
        },
      });
    }
  };

  // ---- merging ----------------------------------------------------------------
  const titleOf = (i: DocumentSummary) => edits.current.get(i.id)?.title || i.proposed?.title || i.title;
  /** Documents that can take part in a merge: read, in the inbox, with pages. */
  const mergeable = items.filter((i) => i.status === "inbox" && (i.pageCount ?? 0) > 0);
  const sameAmount = (a: string, b: string) => {
    const x = triaged.get(a)?.amount;
    return !!x && x === triaged.get(b)?.amount;
  };
  /**
   * Why the AI thinks two inbox documents are pieces of one, if it does. Either
   * document's analysis may have said so: the one read later sees the earlier one.
   */
  const relatedReason = (a: string, b: string) => {
    const from = (x: string, y: string) => items.find((i) => i.id === x)?.proposed?.related?.find((r) => r.id === y && r.kind !== "same_as")?.reason;
    return from(a, b) ?? from(b, a);
  };
  /** Documents the AI says belong with this one, nearest scan first; not ones answered "Not related". */
  const suggestionsFor = (id: string) => {
    const me = mergeable.find((i) => i.id === id);
    if (!me) return [];
    return mergeable
      .filter((i) => i.id !== id && !notRelated.current.has(pairKey(id, i.id)) && relatedReason(id, i.id) !== undefined)
      .sort((a, b) => scanGap(me.addedAt, a.addedAt).minutes - scanGap(me.addedAt, b.addedAt).minutes);
  };
  const openMerge = (into: string, initial: string[]) => {
    if (into === doc?.id && !discardOk("Merging")) return;
    setConfirming(false);
    setMerging({ into, initial });
  };
  const mergeDocs = (into: string): MergeDoc[] => {
    const me = items.find((i) => i.id === into);
    if (!me) return [];
    return [me, ...mergeable.filter((i) => i.id !== into)
      .sort((a, b) =>
        Number(relatedReason(into, b.id) !== undefined) - Number(relatedReason(into, a.id) !== undefined) ||
        Number(sameAmount(into, b.id)) - Number(sameAmount(into, a.id)) ||
        scanGap(me.addedAt, a.addedAt).minutes - scanGap(me.addedAt, b.addedAt).minutes)]
      .map((i) => {
        const t = triaged.get(i.id);
        return { id: i.id, title: titleOf(i), addedAt: i.addedAt, pageCount: i.pageCount ?? 1, sub: [t?.who, t?.amount].filter(Boolean).join(" · ") || undefined };
      });
  };
  const mergeReason = (into: string, id: string) => {
    const a = items.find((i) => i.id === into);
    const b = items.find((i) => i.id === id);
    if (!a || !b) return { text: "", strong: false };
    const gap = scanGap(a.addedAt, b.addedAt);
    const amount = sameAmount(into, id) ? ` · same amount ${triaged.get(id)!.amount}` : "";
    const close = gap.minutes <= SUGGEST_MINUTES;
    const why = relatedReason(into, id);
    return { text: `${close ? "Scanned " : "Uploaded "}${gap.text}${amount}${why ? ` · ${why}` : ""}`, strong: !!why || !!amount };
  };
  const runMerge = async (pages: MergePageRef[]) => {
    if (!merging) return;
    const into = merging.into;
    const ids = [...new Set(pages.map((p) => p.id))];
    setBusy(true);
    try {
      await api.mergeDocuments(into, pages);
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
      return;
    }
    // Close the merge view before the list reloads without the merged documents.
    setMerging(null);
    ids.forEach(forget);
    setPicked(new Set());
    navigate(`/inbox/${into}`);
    setReloadKey((k) => k + 1);
    await Promise.all([loadList(), refresh()]).catch(() => {});
    setBusy(false);
    toast(`Merged ${ids.length} documents${status?.ai ? "; the AI is reading it again" : ""}`, "info", {
      label: "Undo",
      run: async () => {
        await api.unmergeDocument(into);
        await Promise.all([loadList(), refresh()]);
        setReloadKey((k) => k + 1);
        navigate(`/inbox/${into}`);
      },
    });
  };
  const unmerge = async () => {
    if (!doc || !discardOk("Splitting")) return;
    const id = doc.id;
    if (await act(() => api.unmergeDocument(id), "Split back into the documents it was merged from")) {
      forget(id);
      setReloadKey((k) => k + 1);
    }
  };

  // Keyboard: J/K move through the inbox, Ctrl/⌘+Enter files.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      if (unanswered) {
        document.querySelector<HTMLElement>("[data-decision] button")?.focus();
        document.querySelector("[data-decision]")?.scrollIntoView({ block: "center", behavior: "smooth" });
        return;
      }
      void file();
      return;
    }
    if (isTyping(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
    if (merging) return;
    if (e.key === "j") step(1);
    else if (e.key === "m" && doc?.status === "inbox" && doc.hasArchive) openMerge(doc.id, []);
    else if (e.key === "k") step(-1);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  /** Documents ticked in the list, to file in one go. Only "Ready" ones can be ticked. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirming, setConfirming] = useState(false);
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const readyIds = grouped.find((g) => g.id === "ready")!.items.map((i) => i.id);
  // Drop ticks on documents that left "Ready" (filed elsewhere, or edited into needing a decision).
  useEffect(() => {
    if ([...picked].some((id) => !readyIds.includes(id))) setPicked(new Set([...picked].filter((id) => readyIds.includes(id))));
    if (!picked.size) setConfirming(false);
  }, [readyIds.join(), picked]); // eslint-disable-line react-hooks/exhaustive-deps

  const togglePick = (id: string, on: boolean) => {
    setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
    if (on) setConfirming(true);
  };

  /**
   * Files the ticked documents one after another, each with its proposal (or
   * the edits made to it). Documents that only link to or update existing
   * objects go first: a registration that adds a car's plate then lets a bill
   * that mentions only the plate find the car. A document whose proposal now
   * creates an object that looks like one you have is left for you to decide.
   */
  const fileSelected = async () => {
    const ids = readyIds.filter((id) => picked.has(id));
    const filed: string[] = [];
    const failed: string[] = [];
    const skipped: string[] = [];
    setBatch({ done: 0, total: ids.length });
    const drafts = await Promise.all(ids.map(async (id) => {
      const d = await api.getDocument(id).catch(() => null);
      return { id, draft: d ? edits.current.get(id) ?? d.proposal?.draft ?? d.current : null };
    }));
    drafts.sort((a, b) => (a.draft?.newObjects.length ?? 0) - (b.draft?.newObjects.length ?? 0));
    const titleOf = (id: string) => items.find((i) => i.id === id)?.proposed?.title ?? "A document";
    for (const { id, draft: first } of drafts) {
      try {
        if (!first) throw new Error("couldn't load it");
        let d = first;
        if (d.newObjects.length) {
          // Objects filed earlier in this batch may be the ones it proposes: check again.
          const fresh = edits.current.has(id) ? d : (await api.getDocument(id)).proposal?.draft ?? d;
          const existing = await api.objects();
          d = fresh;
          const lookalike = d.newObjects.map((o) => rankMatches(o, existing).likely[0]).find(Boolean);
          if (lookalike && !d.newObjects.every((o) => dismissed.current.has(`${id}:${o.tempId}`))) {
            skipped.push(`${titleOf(id)} (looks like “${lookalike.title}”)`);
            continue;
          }
        }
        await api.saveDocument(id, d, true);
        forget(id);
        filed.push(id);
      } catch (e) {
        failed.push(`${titleOf(id)}: ${(e as Error).message}`);
      } finally {
        setBatch({ done: filed.length + failed.length + skipped.length, total: ids.length });
      }
    }
    setBatch(null);
    setPicked(new Set());
    setConfirming(false);
    await Promise.all([loadList(), refresh()]);
    if (filed.includes(selectedId ?? "")) navigate("/");
    failed.forEach((f) => toast(f, "error"));
    if (skipped.length) toast(`Left in the inbox to check: ${skipped.join("; ")}`);
    if (filed.length) {
      toast(`Filed ${filed.length} document${filed.length > 1 ? "s" : ""}`, "info", {
        label: "Undo",
        run: async () => {
          for (const id of filed) await api.unfileDocument(id);
          await Promise.all([loadList(), refresh()]);
        },
      });
    }
  };

  // ---- value markers -------------------------------------------------------
  const defs = useMemo(() => (draft ? defsFor(catalog, draft) : new Map()), [catalog, draft]);
  const markFor = (path: string): ValueMark | undefined => {
    if (!doc || !draft) return undefined;
    const base = baseline(doc);
    const rev = revised.current.get(doc.id);
    let field: Parameters<typeof provenance>[0] = { type: "date", options: {} };
    let value: DraftValue = null;
    let was: DraftValue = null;
    let wasKnown = false;
    if (path === "date") {
      value = draft.documentDate;
      was = base.documentDate;
      wasKnown = true;
    } else {
      const m = /^c(\d+)\.(.+)$/.exec(path);
      if (!m) return undefined;
      const c = draft.components[Number(m[1])];
      const f = c && defs.get(c.component)?.fields.find((x: { key: string }) => x.key === m[2]);
      if (!f) return undefined;
      field = f;
      value = c.values[m[2]] ?? null;
      const b = base.components[Number(m[1])];
      if (b?.component === c.component) { was = b.values[m[2]] ?? null; wasKnown = true; }
    }
    const show = (v: DraftValue) => (empty(v) ? "empty" : display(field, v, objects));
    if (wasKnown && !same(was ?? null, value ?? null)) return { kind: "you", note: `was ${show(was)}` };
    if (!wasKnown && dirty) return { kind: "you" };
    if (rev?.has(path)) return { kind: "revised", note: `was ${show(rev.get(path)!)}` };
    if (!doc.proposal) return undefined;
    const p = provenance(field, value, doc.content);
    return p.kind === "inferred" ? { kind: "inferred", note: field.type === "boolean" ? "judged, not read" : "not in the text" } : undefined;
  };

  const editCount = doc && draft ? changedPaths(baseline(doc), draft).size : 0;
  const position = selectedId ? reviewable.findIndex((i) => i.id === selectedId) : -1;
  const titleMark = doc && draft && revised.current.get(doc.id)?.has("title");
  const dateMark = markFor("date");

  const pickedItems = items.filter((i) => picked.has(i.id));
  const suggestion = doc && doc.status === "inbox" && !merging ? suggestionsFor(doc.id)[0] : undefined;

  return (
    <div className={cx(styles.page, routeId && styles.pageOpen, confirming && picked.size > 0 && styles.pageConfirming)}>
      <aside className={styles.list}>
        {items.length === 0 && (
          <p className={cx(ui.muted, ui.pad)}>
            Inbox is empty.{" "}
            <span className={styles.wideOnly}>Drop files anywhere, use Upload, or scan to Docket.</span>
            <span className={styles.phoneOnly}>Tap + to scan or upload, or share a file to Docket from another app.</span>
          </p>
        )}
        {grouped.filter((g) => g.items.length).map((g) => (
          <section key={g.id} aria-label={g.label}>
            <div className={cx(ui.groupHead, styles.groupHead)}>
              {g.label} <span className={styles.groupCount}>{g.items.length}</span>
              <span className={ui.spacer} />
              {g.id === "ready" && g.items.length > 0 && !batch && (
                picked.size ? (
                  <>
                    <button className={cx(ui.link, ui.small, styles.groupAction)} onClick={() => setPicked(new Set())}>Clear</button>
                    {picked.size > 1 && (
                      <button
                        className={cx(ui.compact, styles.groupAction)}
                        title="Merge the ticked documents into one"
                        onClick={() => {
                          // Into the one scanned first; the rest follow in scan order.
                          const ids = pickedItems.filter((i) => i.status === "inbox" && i.pageCount).sort((a, b) => a.addedAt.localeCompare(b.addedAt)).map((i) => i.id);
                          if (ids.length < 2) return toast("Only documents that have been read can be merged.", "error");
                          openMerge(ids[0], ids.slice(1));
                        }}
                      >
                        Merge {picked.size}
                      </button>
                    )}
                    <button className={cx(ui.compact, ui.primary, styles.groupAction)} onClick={() => setConfirming(true)}>File {picked.size}…</button>
                  </>
                ) : (
                  <button className={cx(ui.compact, styles.groupAction)} onClick={() => { setPicked(new Set(readyIds)); setConfirming(true); }}>Select {g.items.length}</button>
                )
              )}
            </div>
            {g.items.map((i) => {
              const t = triaged.get(i.id)!;
              const p = i.proposed;
              const d = edits.current.get(i.id) ?? p?.draft;
              return (
                <div key={i.id} className={cx(styles.row, i.id === selectedId && !confirming && styles.rowActive)}>
                  {g.id === "ready" ? (
                    <input
                      type="checkbox"
                      className={styles.pick}
                      aria-label={`Select ${p?.title || i.title}`}
                      checked={picked.has(i.id)}
                      disabled={batch !== null}
                      onChange={(e) => togglePick(i.id, e.target.checked)}
                    />
                  ) : <span />}
                  <button className={styles.rowMain} onClick={() => { setConfirming(false); navigate(`/inbox/${i.id}`); }}>
                    <span className={styles.rowTitle}>{d?.title || p?.title || i.title}</span>
                    <span className={styles.rowDate}>{g.id === "processing" ? "now" : (d?.documentDate ?? i.documentDate ?? "")}</span>
                    {(t.who || t.amount || d?.components.length || i.parts) ? (
                      <span className={styles.rowSub}>
                        {d && <ComponentDots keys={d.components.map((c) => c.component)} catalog={catalog} />}
                        {t.who && <span className={styles.ellipsis}>{t.who}</span>}
                        {t.who && t.amount && <span className={ui.muted}>·</span>}
                        {t.amount && <b className={styles.amount}>{t.amount}</b>}
                        {!!i.parts && <span className={styles.partsTag}>{i.parts} parts · {i.pageCount} pages</span>}
                      </span>
                    ) : null}
                    <RowStatus doc={i} t={t} edited={edits.current.has(i.id)} />
                  </button>
                </div>
              );
            })}
          </section>
        ))}
      </aside>

      {merging ? (
        <Suspense fallback={<section className={cx(styles.preview, styles.previewEmpty)}>Loading…</section>}>
          <MergeView
            key={merging.into}
            into={merging.into}
            docs={mergeDocs(merging.into)}
            initial={merging.initial}
            reason={(id) => mergeReason(merging.into, id)}
            ai={!!status?.ai}
            busy={busy}
            onCancel={() => setMerging(null)}
            onMerge={runMerge}
          />
        </Suspense>
      ) : confirming && picked.size > 0 ? (
        <BatchPanel
          items={pickedItems}
          drafts={(id) => edits.current.get(id) ?? items.find((i) => i.id === id)?.proposed?.draft}
          catalog={catalog}
          objects={objects}
          batch={batch}
          onCancel={() => setConfirming(false)}
          onFile={fileSelected}
          onRemove={(id) => togglePick(id, false)}
        />
      ) : doc && draft ? (
        <>
          <div className={styles.back}>
            <button className={cx(ui.link, styles.backLink)} onClick={() => navigate("/")}>‹ Inbox</button>
            <span className={ui.spacer} />
            {position >= 0 && <span className={cx(ui.small, ui.muted)}>{position + 1} of {reviewable.length}</span>}
            <button className={cx(ui.compact, styles.stepBtn)} onClick={() => step(-1)} aria-label="Previous document"><Icon name="up" size={16} /></button>
            <button className={cx(ui.compact, styles.stepBtn)} onClick={() => step(1)} aria-label="Next document"><Icon name="down" size={16} /></button>
          </div>
          <section className={cx(styles.preview, previewOpen && styles.previewOpen)}>
            <Preview doc={doc} highlight={locate} pageTools={pageTools} />
            <button className={styles.previewToggle} onClick={() => setPreviewOpen((v) => !v)}>
              {previewOpen ? <><Icon name="close" size={14} /> Close</> : <><Icon name="expand" size={14} /> View page</>}
            </button>
          </section>
          <section className={styles.editor} onMouseLeave={() => setLocate(null)}>
            {ACTIVE.includes(doc.status) ? (
              <div className={styles.editorBody}>
                <p className={cx(ui.muted, ui.pulse)}>{doc.status === "queued" && doc.error ? "Failed, retrying soon" : STATUS_LABEL[doc.status]}</p>
                {doc.error && <div className={cx(ui.alert, ui.warn)}>{doc.error}</div>}
              </div>
            ) : (
              <>
                <div className={styles.editorBody}>
                  <header className={styles.head}>
                    <input
                      className={cx(quietClass, styles.title, titleMark && styles.titleRevised)}
                      value={draft.title}
                      aria-label="Title"
                      placeholder="Title"
                      onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    />
                    <div className={styles.meta}>
                      <span className={cx(styles.dateBox, dateMark?.kind === "inferred" && styles.dateInferred, dateMark?.kind === "you" && styles.dateYou)} title={dateMark?.note}>
                        <DateInput
                          quiet
                          value={draft.documentDate}
                          aria-label="Document date"
                          onChange={(v) => setDraft({ ...draft, documentDate: v })}
                          onFocus={() => setLocate(draft.documentDate ? [draft.documentDate] : null)}
                        />
                      </span>
                      <span>·</span>
                      <span title={doc.proposal ? `Proposed by ${doc.proposal.model}` : undefined}>{doc.proposal ? <>AI proposal <span className={ui.muted}>· {doc.proposal.model.replace(/^claude-/, "")}</span></> : "No AI proposal"}</span>
                      <span className={styles.metaFile} title={doc.originalFilename}>· {doc.mergeParts ? doc.mergeParts.map((p) => p.filename).join(" + ") : doc.originalFilename}</span>
                    </div>
                  </header>

                  {doc.status === "failed" && (
                    <div className={cx(ui.alert, ui.error)}>
                      <p className={styles.alertText}>Couldn’t read this document. {doc.error?.split("\n\n")[0]}</p>
                      {doc.error?.includes("\n\n") && (
                        <details className={ui.small}>
                          <summary className={ui.muted}>Details</summary>
                          <pre className={styles.errorDetail}>{doc.error.split("\n\n").slice(1).join("\n\n")}</pre>
                        </details>
                      )}
                      <p className={cx(styles.alertText, ui.small)}>Delete it and send it again, or fill in the details by hand and file it as it is.</p>
                      <div className={styles.alertActions}>
                        <a className={cx(ui.button, ui.compact)} href={fileUrl(doc.id, "original", true)}>Download original</a>
                        <button className={ui.compact} disabled={busy} onClick={() => reanalyze(true)}>Try again</button>
                        <button className={cx(ui.compact, ui.danger)} disabled={busy} onClick={remove}>Delete</button>
                      </div>
                    </div>
                  )}
                  {doc.status === "inbox" && doc.error && (
                    <div className={cx(ui.alert, ui.warn)}>
                      <p className={styles.alertText}>{doc.error}</p>
                      {status?.ai && !doc.proposal && (
                        <div className={styles.alertActions}>
                          <button className={ui.compact} disabled={busy} onClick={() => reanalyze(false)}>Run AI now</button>
                        </div>
                      )}
                    </div>
                  )}

                  {doc.status === "inbox" && !doc.error && !doc.content.trim() && !draft.components.length && (
                    <div className={cx(ui.alert, ui.warn)}>
                      <p className={styles.alertText}>No text was found on {doc.pageCount === 1 ? "this page" : "these pages"}. If it’s a blank sheet, delete it.</p>
                      <div className={styles.alertActions}>
                        <button className={ui.compact} disabled={busy} onClick={remove}>Delete</button>
                      </div>
                    </div>
                  )}

                  {copies.map((c) => (
                    <CopyDecision
                      key={c.id}
                      copy={c}
                      doc={doc}
                      busy={busy}
                      onKeepThis={() => trashCopy(c)}
                      onKeepOther={remove}
                      onNotSame={() => {
                        notRelated.current.add(pairKey(doc.id, c.id));
                        try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...notRelated.current].slice(-200))); } catch { /* remembered for this visit */ }
                        bump();
                      }}
                    />
                  ))}

                  {doc.status === "inbox" && suggestion && (
                    <div className={styles.suggest}>
                      {suggestion.hasThumb ? <img className={styles.suggestThumb} src={thumbUrl(suggestion.id)} alt="" /> : <span />}
                      <div className={styles.suggestText}>
                        <b>Part of this document?</b>
                        <span className={ui.small}>“{titleOf(suggestion)}”, scanned {scanGap(doc.addedAt, suggestion.addedAt).text}</span>
                        <span className={ui.small}><span className={ui.aiMark}>AI</span> {relatedReason(doc.id, suggestion.id)}</span>
                      </div>
                      <div className={styles.suggestActions}>
                        <button className={cx(ui.primary, ui.compact)} onClick={() => openMerge(doc.id, [suggestion.id])}>Merge…</button>
                        <button
                          className={cx(ui.compact, ui.ghost)}
                          title="Not related"
                          onClick={() => {
                            notRelated.current.add(pairKey(doc.id, suggestion.id));
                            try { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...notRelated.current].slice(-200))); } catch { /* remembered for this visit */ }
                            bump();
                          }}
                        >
                          Not related
                        </button>
                      </div>
                    </div>
                  )}

                  {doc.proposal && (
                    <div className={styles.why}>
                      <span className={ui.aiMark}>AI</span>
                      <div>
                        <p>{doc.proposal.reasoning}</p>
                        {!!doc.proposal.matched?.length && <p className={cx(ui.small, ui.muted)}>{doc.proposal.matched.join(" ")}</p>}
                        {doc.proposal.warnings.length > 0 && (
                          <details className={ui.small}>
                            <summary className={ui.muted}>{doc.proposal.warnings.length} item{doc.proposal.warnings.length === 1 ? "" : "s"} dropped while checking the proposal</summary>
                            <ul className={styles.plainList}>{doc.proposal.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                          </details>
                        )}
                      </div>
                    </div>
                  )}

                  {decisions.map(({ o, best }) => (
                    <Decision
                      key={o.tempId}
                      proposed={o}
                      existing={best!}
                      catalog={catalog}
                      objects={objects}
                      onYes={() => sameAs(o.tempId, best!.id)}
                      onNo={() => { dismissed.current.add(`${doc.id}:${o.tempId}`); bump(); }}
                    />
                  ))}

                  <fieldset className={styles.editorFieldset} disabled={revising}>
                    <DraftEditor
                      review
                      draft={draft}
                      onChange={setDraft}
                      catalog={catalog}
                      objects={objects}
                      showDate
                      selfId={doc.id}
                      onSameAs={sameAs}
                      allowNewObjects
                      markFor={markFor}
                      onLocate={(n) => setLocate(n.length ? n : null)}
                    />
                  </fieldset>
                </div>

                <div className={styles.foot}>
                  {status?.ai && doc.status === "inbox" && (
                    <form className={cx(styles.revise, asking && styles.reviseOpen)} onSubmit={(e) => { e.preventDefault(); void revise(); }}>
                      {!!doc.proposal?.feedback?.length && (
                        <ul className={cx(ui.small, ui.muted, styles.plainList)}>
                          {doc.proposal.feedback.map((f, i) => <li key={i}>You asked: {f}</li>)}
                        </ul>
                      )}
                      <div className={styles.reviseRow}>
                        <span className={ui.aiMark}>AI</span>
                        <input
                          value={feedback}
                          disabled={revising}
                          onChange={(e) => setFeedback(e.target.value)}
                          placeholder={doc.proposal ? "Ask for a change, e.g. “it was paid by Visa”" : "Tell the AI how to file this document"}
                          aria-label="Ask the AI for a change"
                        />
                        <button className={ui.compact} disabled={revising || feedback.trim().length < 2}>{revising ? "Revising…" : "Revise"}</button>
                      </div>
                    </form>
                  )}
                  <div className={styles.fileRow}>
                    <button className={cx(ui.primary, styles.fileBtn)} disabled={!canFile} onClick={file} title={unanswered ? "Answer the question above first" : "Ctrl/⌘ + Enter"}>
                      {unanswered ? "Answer the question above" : <>{fileLabel(draft)} <kbd className={styles.keysHint}>⌘↵</kbd></>}
                    </button>
                    {status?.ai && doc.status === "inbox" && (
                      <button className={styles.askBtn} onClick={() => setAsking((v) => !v)} aria-expanded={asking}>Ask AI</button>
                    )}
                    <button onClick={() => step(1)} title="Next document (J)">Skip <kbd className={styles.keysHint}>J</kbd></button>
                    <span className={ui.spacer} />
                    {editCount > 0 && (
                      <button
                        className={cx(ui.link, ui.small)}
                        disabled={busy}
                        title="Go back to the AI's proposal"
                        onClick={() => { if (discardOk("Resetting")) { setDraftState(structuredClone(baseline(doc))); forget(doc.id); } }}
                      >
                        {editCount} edit{editCount === 1 ? "" : "s"} · reset
                      </button>
                    )}
                    <MoreMenu>
                      {status?.ai && <button disabled={busy} onClick={() => reanalyze(false)}>Re-run AI</button>}
                      <button disabled={busy} onClick={() => reanalyze(true)}>Redo OCR</button>
                      {doc.status === "inbox" && doc.hasArchive && (
                        <button disabled={busy} onClick={() => openMerge(doc.id, [])}>Merge with… <kbd className={styles.keysHint}>M</kbd></button>
                      )}
                      {doc.splitsInto > 1 && (
                        <button disabled={busy} onClick={unmerge}>Split back into {doc.splitsInto} documents</button>
                      )}
                      <hr />
                      <button className={ui.danger} disabled={busy} onClick={remove}>Move to trash</button>
                    </MoreMenu>
                  </div>
                </div>
              </>
            )}
          </section>
        </>
      ) : (
        <section className={cx(styles.preview, styles.previewEmpty)}>{items.length ? "Select a document" : ""}</section>
      )}
    </div>
  );
}

/** The line under a row: its question, what filing it does, or its processing state. */
function RowStatus({ doc, t, edited }: { doc: DocumentSummary; t: Triage; edited: boolean }) {
  const e = t.effects;
  let body: React.ReactNode;
  if (t.group === "processing") body = <span className={cx(styles.statusMuted, ui.pulse)}>{doc.status === "queued" && doc.error ? "Failed, retrying soon" : STATUS_LABEL[doc.status]}</span>;
  else if (t.group === "failed") body = <span className={styles.statusFail}>Couldn’t read · fill in by hand or retry</span>;
  else if (t.questions.length) body = <span className={styles.statusAsk}>? {t.questions[0]}{t.questions.length > 1 ? ` (+${t.questions.length - 1})` : ""}</span>;
  else if (e?.creates.length) body = <span className={styles.statusNew}>+ creates {e.creates.join(", ")}</span>;
  else if (e?.updates.length) body = <span className={styles.statusChange}>~ {e.updates[0]}</span>;
  else if (e?.links.length) body = <span className={styles.statusMuted}>links {e.links.join(", ")}</span>;
  else body = <span className={styles.statusMuted}>Nothing else changes</span>;
  return <span className={styles.rowStatus}>{body}{edited && <span className={styles.edited}> · edited</span>}</span>;
}

function MoreMenu({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  return (
    <details className={cx(ui.menuWrap, styles.more)} ref={ref}>
      <summary className={cx(ui.button, ui.ghost)} aria-label="More actions">⋯</summary>
      <div className={cx(ui.menu, styles.menuUp)} onClick={() => ref.current?.removeAttribute("open")}>{children}</div>
    </details>
  );
}

/**
 * "Is this the 2019 Honda Civic you already have?", with the proposal and
 * the existing object side by side so you can see why it might be.
 */
function Decision(props: {
  proposed: Draft["newObjects"][number];
  existing: ObjectSummary;
  catalog: ComponentDef[];
  objects: ObjectSummary[];
  onYes: () => void;
  onNo: () => void;
}) {
  const { proposed: o, existing, catalog } = props;
  const [detail, setDetail] = useState<ObjectDetail | null>(null);
  useEffect(() => {
    let live = true;
    api.getObject(existing.id).then((d) => live && setDetail(d)).catch(() => {});
    return () => { live = false; };
  }, [existing.id]);

  const rows: Array<{ label: string; mine: string; theirs: string }> = [];
  for (const c of o.components) {
    const def = catalog.find((x) => x.key === c.component);
    const theirs = detail?.current.components.find((x) => x.component === c.component);
    for (const f of def?.fields ?? []) {
      const a = c.values[f.key] ?? null;
      const b = theirs?.values[f.key] ?? null;
      if (empty(a) && empty(b)) continue;
      rows.push({ label: f.label, mine: display(f, a, props.objects), theirs: display(f, b, props.objects) });
    }
  }
  const adds = rows.filter((r) => r.mine && !r.theirs).map((r) => r.label.toLowerCase());

  return (
    <div className={styles.decision} role="group" aria-label="A decision for you" data-decision>
      <div className={styles.question}>
        <span className={styles.qmark} aria-hidden="true">?</span>
        Is “{o.title}” the {existing.title} you already have?
      </div>
      {rows.length > 0 && (
        <div className={styles.compare}>
          <span /><span className={styles.compareHead}>In this document</span><span className={styles.compareHead}>{existing.title}</span>
          {rows.map((r) => {
            const match = !!r.mine && r.mine.toLowerCase() === r.theirs.toLowerCase();
            return (
              <div className={styles.compareRow} key={r.label}>
                <span className={ui.muted}>{r.label}</span>
                <span className={cx(match && styles.match)}>{r.mine || <em className={ui.muted}>not shown</em>}</span>
                <span className={cx(match && styles.match)}>{r.theirs || <em className={ui.muted}>none yet</em>}</span>
              </div>
            );
          })}
        </div>
      )}
      <div className={styles.decisionActions}>
        <button className={cx(ui.compact, ui.primary)} onClick={props.onYes}>Yes, link it{adds.length ? ` and add the ${adds.join(", ")}` : ""}</button>
        <button className={ui.compact} onClick={props.onNo}>No, create a new one</button>
      </div>
    </div>
  );
}

/** "Same document as …?": another copy the AI found, side by side, and what to keep. */
function CopyDecision(props: { copy: Copy; doc: DocumentDetail; busy: boolean; onKeepThis: () => void; onKeepOther: () => void; onNotSame: () => void }) {
  const { copy: c, doc } = props;
  const when = c.addedAt ? `in the inbox, scanned ${scanGap(doc.addedAt, c.addedAt).text}` : "already filed";
  const href = c.filed ? `/documents/${c.id}` : `/inbox/${c.id}`;
  return (
    <div className={styles.decision} role="group" aria-label="A decision for you" data-decision>
      <div className={styles.question}>
        <span className={styles.qmark} aria-hidden="true">?</span>
        <span>Same document as <Link to={href}>“{c.title}”</Link>, {when}?</span>
      </div>
      <p className={cx(ui.small, styles.copyReason)}><span className={ui.aiMark}>AI</span> {c.reason}</p>
      <div className={styles.copyThumbs}>
        <figure>{doc.hasThumb ? <img src={thumbUrl(doc.id)} alt="" /> : <span />}<figcaption>This one</figcaption></figure>
        <figure>{c.hasThumb ? <Link to={href}><img src={thumbUrl(c.id)} alt="" /></Link> : <span />}<figcaption>{c.filed ? "Filed" : "Other"}</figcaption></figure>
      </div>
      <div className={styles.decisionActions}>
        {c.filed ? (
          <button className={cx(ui.compact, ui.primary)} disabled={props.busy} onClick={props.onKeepOther}>Delete this copy</button>
        ) : (
          <>
            <button className={cx(ui.compact, ui.primary)} disabled={props.busy} onClick={props.onKeepThis}>Keep this one</button>
            <button className={ui.compact} disabled={props.busy} onClick={props.onKeepOther}>Keep the other</button>
          </>
        )}
        <button className={ui.compact} onClick={props.onNotSame}>Not the same</button>
      </div>
    </div>
  );
}

/**
 * Before filing several documents: each one with what filing it does, so a
 * batch is never filed blind.
 */
function BatchPanel(props: {
  items: DocumentSummary[];
  drafts: (id: string) => Draft | undefined;
  catalog: ComponentDef[];
  objects: ObjectSummary[];
  batch: { done: number; total: number } | null;
  onCancel: () => void;
  onFile: () => void;
  onRemove: (id: string) => void;
}) {
  const { items, catalog, objects } = props;
  const all = items.map((i) => ({ i, d: props.drafts(i.id), e: props.drafts(i.id) ? effectsOf(props.drafts(i.id)!, catalog, objects) : null }));
  const creates = all.reduce((n, x) => n + (x.e?.creates.length ?? 0), 0);
  const changes = all.reduce((n, x) => n + (x.e?.updates.length ?? 0), 0);
  const summary = [
    creates ? `${creates} new object${creates === 1 ? "" : "s"} created` : "Nothing new is created",
    changes ? `${changes} existing object${changes === 1 ? "" : "s"} changed` : "no existing object changes",
  ].join("; ");
  return (
    <section className={styles.batch} aria-label="File several documents">
      <div className={styles.batchHead}>
        <h3>File {items.length} document{items.length === 1 ? "" : "s"}</h3>
        <p className={cx(ui.small, ui.muted)}>{summary}.</p>
      </div>
      <div className={styles.batchList}>
        {all.map(({ i, d, e }) => {
          const total = d && amountOf(d, catalog, objects);
          return (
            <div key={i.id} className={styles.batchRow}>
              <div className={styles.batchMain}>
                <div className={styles.batchTitle}>{d?.title ?? i.title}</div>
                <div className={cx(ui.small, ui.muted)}>
                  {d?.components.map((c) => catalog.find((x) => x.key === c.component)?.name ?? c.component).join(" + ")}
                  {d?.documentDate && ` · ${d.documentDate}`}
                  {!!e?.links.length && ` · links ${e.links.join(", ")}`}
                </div>
                {e?.creates.map((t) => <div key={t} className={styles.batchEffect}><span className={ui.tagNew}>new</span> {t}</div>)}
                {e?.updates.map((t) => <div key={t} className={styles.batchEffect}><span className={ui.tagChange}>change</span> {t}</div>)}
              </div>
              <span className={styles.amount}>{total}</span>
              <button className={ui.icon} title="Leave this one out" onClick={() => props.onRemove(i.id)} disabled={!!props.batch}>✕</button>
            </div>
          );
        })}
      </div>
      <p className={cx(ui.small, ui.muted, styles.batchNote)}>Documents that only link to or update existing objects are filed first, so later ones can find what they add.</p>
      <div className={styles.batchActions}>
        {props.batch ? (
          <span className={ui.small}>Filing {props.batch.done} of {props.batch.total}…</span>
        ) : (
          <>
            <button className={cx(ui.primary, styles.fileBtn)} onClick={props.onFile}>File {items.length}</button>
            <button onClick={props.onCancel}>Cancel</button>
          </>
        )}
      </div>
    </section>
  );
}

function amountOf(d: Draft, catalog: ComponentDef[], objects: ObjectSummary[]): string {
  const defs = defsFor(catalog, d);
  for (const c of d.components) {
    for (const f of defs.get(c.component)?.fields ?? []) {
      const v = c.values[f.key];
      if (f.type === "money" && typeof v === "number") return display({ ...f, options: {} }, v, objects);
    }
  }
  return "";
}
