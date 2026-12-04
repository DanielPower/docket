import { z } from "zod";
import { sql } from "../db.ts";
import { HttpError } from "../errors.ts";
import {
  CHAT_PROVIDERS,
  DEFAULT_BASE_URL,
  DEFAULT_QUERY_PREFIX,
  EFFORTS,
  EMBEDDING_PROVIDERS,
  type AiSettingsInput,
  type AiSettingsView,
  type ApiProvider,
  type ChatSettings,
  type Effort,
  type EmbeddingSettings,
} from "../shared/aiSettings.ts";

/** The settings as stored, keys included. */
export interface StoredAiSettings {
  chat: ChatSettings & { apiKey: string };
  embeddings: EmbeddingSettings & { apiKey: string };
  updatedAt: string | null;
}

/** Everything needed to call a provider's API. */
export interface Connection {
  provider: ApiProvider;
  baseUrl: string;
  apiKey: string;
}

export interface ChatConfig extends Connection {
  model: string;
  effort: Effort;
}

export interface EmbeddingConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  queryPrefix: string;
  documentPrefix: string;
}

export const DEFAULT_SETTINGS: StoredAiSettings = {
  chat: { provider: "off", baseUrl: "", apiKey: "", model: "", effort: "" },
  embeddings: { provider: "off", baseUrl: "", apiKey: "", model: "", queryPrefix: DEFAULT_QUERY_PREFIX, documentPrefix: "" },
  updatedAt: null,
};

const ChatInput = z.object({
  provider: z.enum(CHAT_PROVIDERS),
  baseUrl: z.string().trim(),
  model: z.string().trim(),
  effort: z.enum(EFFORTS),
  apiKey: z.string().optional(),
});

const EmbeddingInput = z.object({
  provider: z.enum(EMBEDDING_PROVIDERS),
  baseUrl: z.string().trim(),
  model: z.string().trim(),
  queryPrefix: z.string(),
  documentPrefix: z.string(),
  apiKey: z.string().optional(),
});

export const AiSettingsInputSchema = z.object({ chat: ChatInput, embeddings: EmbeddingInput });

export const normalizeUrl = (u: string) => u.trim().replace(/\/+$/, "");

/** The base URL to call: the one given, or the provider's default. */
export function effectiveBaseUrl(provider: ApiProvider, baseUrl: string): string {
  return normalizeUrl(baseUrl) || DEFAULT_BASE_URL[provider];
}

/**
 * The key to use for a changed connection: a newly typed one, none when it
 * was removed, or the saved one, but only if the provider and server are the
 * same as when it was saved. Otherwise a key could be sent to a new server
 * by whoever changed the URL.
 */
export function resolveKey(
  saved: { provider: string; baseUrl: string; apiKey: string },
  next: { provider: string; baseUrl: string; apiKey?: string },
): string {
  if (next.apiKey !== undefined) return next.apiKey.trim();
  if (saved.provider === next.provider && normalizeUrl(saved.baseUrl) === normalizeUrl(next.baseUrl)) return saved.apiKey;
  return "";
}

/** Merges what the settings page sent with what's saved, and checks it. Throws HttpError on bad input. */
export function mergeSettings(saved: StoredAiSettings, input: AiSettingsInput): StoredAiSettings {
  const chat = { ...input.chat, baseUrl: normalizeUrl(input.chat.baseUrl), apiKey: resolveKey(saved.chat, input.chat) };
  const embeddings = { ...input.embeddings, baseUrl: normalizeUrl(input.embeddings.baseUrl), apiKey: resolveKey(saved.embeddings, input.embeddings) };

  if (chat.provider !== "off") {
    if (!chat.model) throw new HttpError(400, "Choose a language model.");
    if (chat.provider === "openai_compatible" && !chat.baseUrl) throw new HttpError(400, "Enter the base URL of the language model's server.");
    checkUrl(chat.baseUrl, "language model");
  }
  if (embeddings.provider !== "off") {
    if (!embeddings.model) throw new HttpError(400, "Choose an embedding model.");
    if (embeddings.provider === "chat" && chat.provider !== "openai" && chat.provider !== "openai_compatible") {
      throw new HttpError(400, "Embeddings can only share the language model's server when it's OpenAI or OpenAI-compatible.");
    }
    if (embeddings.provider === "openai_compatible" && !embeddings.baseUrl) throw new HttpError(400, "Enter the base URL of the embeddings server.");
    if (embeddings.provider !== "chat") checkUrl(embeddings.baseUrl, "embeddings");
  }
  return { chat, embeddings, updatedAt: saved.updatedAt };
}

function checkUrl(u: string, what: string) {
  if (!u) return;
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw new HttpError(400, `The ${what} base URL isn't a valid URL.`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new HttpError(400, `The ${what} base URL must start with http:// or https://.`);
}

export function chatConfigOf(s: StoredAiSettings): ChatConfig | null {
  const c = s.chat;
  if (c.provider === "off" || !c.model) return null;
  const baseUrl = effectiveBaseUrl(c.provider, c.baseUrl);
  if (!baseUrl) return null;
  return { provider: c.provider, baseUrl, apiKey: c.apiKey, model: c.model, effort: c.effort };
}

export function embeddingConfigOf(s: StoredAiSettings): EmbeddingConfig | null {
  const e = s.embeddings;
  if (e.provider === "off" || !e.model) return null;
  let conn: { baseUrl: string; apiKey: string };
  if (e.provider === "chat") {
    if (s.chat.provider !== "openai" && s.chat.provider !== "openai_compatible") return null;
    conn = { baseUrl: effectiveBaseUrl(s.chat.provider, s.chat.baseUrl), apiKey: s.chat.apiKey };
  } else {
    conn = { baseUrl: effectiveBaseUrl(e.provider, e.baseUrl), apiKey: e.apiKey };
  }
  if (!conn.baseUrl) return null;
  return { ...conn, model: e.model, queryPrefix: e.queryPrefix, documentPrefix: e.documentPrefix };
}

const keyInfo = (k: string) => ({ apiKeySet: !!k, apiKeyHint: k.length >= 12 ? k.slice(-4) : "" });

export function viewOf(s: StoredAiSettings): AiSettingsView {
  const { apiKey: ck, ...chat } = s.chat;
  const { apiKey: ek, ...embeddings } = s.embeddings;
  return { chat: { ...chat, ...keyInfo(ck) }, embeddings: { ...embeddings, ...keyInfo(ek) }, updatedAt: s.updatedAt };
}

function fromStored(value: unknown, updatedAt: string | null): StoredAiSettings {
  const v = (value ?? {}) as Partial<StoredAiSettings>;
  return {
    chat: { ...DEFAULT_SETTINGS.chat, ...v.chat },
    embeddings: { ...DEFAULT_SETTINGS.embeddings, ...v.embeddings },
    updatedAt,
  };
}

// ---------------------------------------------------------------------------
// The current settings, kept in memory so hot paths don't query for them.

let current: StoredAiSettings = DEFAULT_SETTINGS;
const listeners: Array<() => void> = [];

export const aiSettings = () => current;
export const chatConfig = () => chatConfigOf(current);
export const embeddingConfig = () => embeddingConfigOf(current);

/** Runs fn whenever the settings change, in this process or another one. */
export function onSettingsChange(fn: () => void): void {
  listeners.push(fn);
}

export async function loadSettings(): Promise<void> {
  const [row] = await sql<{ value: unknown; updated_at: Date }[]>`select value, updated_at from setting where key = 'ai'`;
  current = fromStored(row?.value, row ? row.updated_at.toISOString() : null);
  for (const fn of listeners) fn();
}

/** Loads the settings, and reloads them when another process saves. */
export async function startSettings(log: (m: string) => void): Promise<void> {
  await loadSettings();
  sql
    .listen("docket_settings", () => {
      loadSettings().catch((err) => log(`reloading settings failed: ${(err as Error).message}`));
    })
    .catch((err) => log(`can't listen for settings changes; restart other Docket processes after changing settings: ${(err as Error).message}`));
}

export async function saveAiSettings(input: AiSettingsInput): Promise<AiSettingsView> {
  const merged = mergeSettings(current, input);
  const { updatedAt: _, ...value } = merged;
  await sql`
    insert into setting (key, value) values ('ai', ${sql.json(value as never)})
    on conflict (key) do update set value = excluded.value, updated_at = now()`;
  await loadSettings();
  return viewOf(current);
}
