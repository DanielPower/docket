import type {
  AggregateResult,
  AggregateSpec,
  AskResponse,
  ComponentDef,
  InterpretedSearch,
  ComponentInput,
  DocumentDetail,
  DocumentSummary,
  Draft,
  ObjectDetail,
  ObjectSummary,
  PageOp,
  Proposal,
} from "./types";
import type { AiSettingsInput, AiSettingsView, ConnectionTest } from "../../server/src/shared/aiSettings.ts";

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : undefined,
    body: body instanceof FormData ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

export interface DuplicateGroup {
  reason: string;
  /** true: same identifier value; false: similar names, check before merging */
  certain: boolean;
  objects: Array<{ id: string; title: string; documentCount: number }>;
}

export interface SemanticStatus {
  /** An embedding model is set up in Settings; when false, semantic search is off on purpose. */
  configured: boolean;
  available: boolean;
  /** Why it's off; empty when on. */
  reason: string;
  /** Docket is still trying to reach the embeddings API. */
  retrying: boolean;
  model: string;
  /** Documents not yet embedded with the current model. */
  pending: number;
  /** The background embedding job's latest failure, if it hasn't succeeded since. */
  lastError: string | null;
}

export interface Status {
  ai: boolean;
  /** The language model set up in Settings; null when AI is off. */
  model: string | null;
  semantic: SemanticStatus;
  counts: Record<string, number>;
}

export interface SearchQuery {
  q?: string;
  status?: string[];
  component?: string[];
  ref?: string;
  where?: string[];
  from?: string;
  to?: string;
  sort?: string;
  semantic?: boolean;
  /** Include each document's field values. */
  values?: boolean;
  limit?: number;
  offset?: number;
}

function qs(params: SearchQuery): string {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (k === "values") { if (v) u.set(k, "1"); continue; }
    if (v === undefined || v === "" || v === true || (Array.isArray(v) && !v.length)) continue;
    if (v === false) { u.set(k, "0"); continue; }
    if (Array.isArray(v)) {
      if (k === "where") v.forEach((x) => u.append(k, x));
      else u.set(k, v.join(","));
    } else u.set(k, String(v));
  }
  return u.toString();
}

export const api = {
  status: () => request<Status>("GET", "/api/status"),
  retrySemantic: () => request<SemanticStatus>("POST", "/api/semantic/retry"),
  aiSettings: () => request<AiSettingsView>("GET", "/api/settings/ai"),
  saveAiSettings: (s: AiSettingsInput) => request<AiSettingsView>("PUT", "/api/settings/ai", s),
  listModels: (target: "chat" | "embeddings", settings: AiSettingsInput) =>
    request<{ models: string[] }>("POST", "/api/settings/ai/models", { target, settings }),
  testConnection: (target: "chat" | "embeddings", settings: AiSettingsInput) =>
    request<ConnectionTest>("POST", "/api/settings/ai/test", { target, settings }),

  searchDocuments: (p: SearchQuery) =>
    request<{ total: number; items: DocumentSummary[]; semantic: boolean }>("GET", `/api/documents?${qs(p)}`),
  aggregate: (p: SearchQuery, spec: AggregateSpec) => request<AggregateResult>("POST", `/api/documents/aggregate?${qs(p)}`, spec),
  interpret: (question: string) => request<InterpretedSearch>("POST", "/api/ai/interpret", { question }),
  ask: (question: string, history: Array<{ question: string; answer: string }> = []) => request<AskResponse>("POST", "/api/ai/ask", { question, history }),
  getDocument: (id: string) => request<DocumentDetail>("GET", `/api/documents/${id}`),
  saveDocument: (id: string, draft: Draft, file: boolean) => request<{ ok: true }>("PUT", `/api/documents/${id}/draft`, { draft, file }),
  revise: (id: string, draft: Draft, feedback: string) => request<Proposal>("POST", `/api/documents/${id}/revise`, { draft, feedback }),
  reconcile: (draft: Draft, sameAs: Record<string, string> = {}) =>
    request<{ draft: Draft; notes: string[] }>("POST", "/api/drafts/reconcile", { draft, sameAs }),
  /** Rewrites the pages (rotate, flip, crop, reorder, remove) and reads the text again. */
  editPages: (id: string, pages: PageOp[]) => request<{ ok: true }>("PUT", `/api/documents/${id}/pages`, { pages }),
  revertPages: (id: string) => request<{ ok: true }>("POST", `/api/documents/${id}/pages/revert`),
  /** Merges inbox documents into `id`, in this page order (every page of each, once). */
  mergeDocuments: (id: string, pages: Array<{ id: string; page: number }>) => request<{ ok: true }>("POST", `/api/documents/${id}/merge`, { pages }),
  /** Undoes the latest merge: the merged documents come back as they were. */
  unmergeDocument: (id: string) => request<{ restored: string[] }>("POST", `/api/documents/${id}/unmerge`),
  reanalyze: (id: string, ocr = false) => request<{ ok: true }>("POST", `/api/documents/${id}/reanalyze`, { ocr }),
  /** To the trash; `forever` deletes the document and its files now. */
  deleteDocument: (id: string, forever = false) => request<{ ok: true }>("DELETE", `/api/documents/${id}${forever ? "?forever=1" : ""}`),
  restoreDocument: (id: string) => request<{ ok: true }>("POST", `/api/documents/${id}/restore`),
  unfileDocument: (id: string) => request<{ ok: true }>("POST", `/api/documents/${id}/unfile`),
  emptyTrash: () => request<{ deleted: number }>("DELETE", "/api/trash"),
  upload: (files: File[]) => {
    const form = new FormData();
    files.forEach((f) => form.append("file", f, f.name));
    return request<{ results: Array<{ filename: string; id?: string; duplicate?: boolean; restored?: boolean; error?: string }> }>("POST", "/api/documents", form);
  },

  components: () => request<ComponentDef[]>("GET", "/api/components"),
  createComponent: (c: ComponentInput) => request<{ id: string }>("POST", "/api/components", c),
  updateComponent: (id: string, c: ComponentInput) => request<{ ok: true }>("PUT", `/api/components/${id}`, c),
  deleteComponent: (id: string, force = false) => request<{ ok: true }>("DELETE", `/api/components/${id}${force ? "?force=1" : ""}`),
  generateComponent: (description: string) =>
    request<{ component: ComponentInput; notes: string }>("POST", "/api/ai/generate-component", { description }),

  objects: (q?: string) => request<ObjectSummary[]>("GET", `/api/objects${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  getObject: (id: string) => request<ObjectDetail>("GET", `/api/objects/${id}`),
  createObject: (draft: Draft, notes: string) => request<{ id: string }>("POST", "/api/objects", { draft, notes }),
  saveObject: (id: string, draft: Draft, notes: string) => request<{ ok: true }>("PUT", `/api/objects/${id}`, { draft, notes }),
  duplicateObjects: () => request<DuplicateGroup[]>("GET", "/api/objects/duplicates"),
  mergeObject: (id: string, into: string) => request<{ kept: string[]; discarded: string[] }>("POST", `/api/objects/${id}/merge`, { into }),
  deleteObject: (id: string) => request<{ ok: true }>("DELETE", `/api/objects/${id}`),
};

/** `version` (DocumentDetail.fileVersion) makes a new URL whenever page edits rewrite the PDF. */
export const fileUrl = (id: string, kind: "archive" | "original" = "archive", download = false, version?: string) =>
  `/api/documents/${id}/file?kind=${kind}${download ? "&download=1" : ""}${version ? `&v=${version}` : ""}`;
/** One upload of a merged document (DocumentDetail.mergeParts, by index). */
export const partUrl = (id: string, n: number) => `/api/documents/${id}/parts/${n}/file`;
export const thumbUrl = (id: string) => `/api/documents/${id}/thumb`;
