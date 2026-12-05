/**
 * AI provider settings, shared by the server and the settings page. Docket
 * talks to a language model (analysis, Ask, search questions, component
 * design) and, optionally, an embedding model (search by meaning). Both are
 * configured in the app and stored in the database; API keys never leave the
 * server.
 */

export const CHAT_PROVIDERS = ["off", "anthropic", "openai", "openai_compatible"] as const;
export type ChatProvider = (typeof CHAT_PROVIDERS)[number];

/** "chat" reuses the language model's base URL and key (e.g. one llama-swap server for both). */
export const EMBEDDING_PROVIDERS = ["off", "chat", "openai", "openai_compatible"] as const;
export type EmbeddingProvider = (typeof EMBEDDING_PROVIDERS)[number];

/** A provider Docket can actually call. */
export type ApiProvider = "anthropic" | "openai" | "openai_compatible";

/**
 * "" sends nothing and leaves it to the model. "none" turns reasoning off
 * (OpenAI-style APIs only; Anthropic has no such setting). Anthropic takes
 * low to max; OpenAI-style APIs low to high.
 */
export const EFFORTS = ["", "none", "low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const PROVIDER_LABELS: Record<ChatProvider | EmbeddingProvider, string> = {
  off: "Off",
  anthropic: "Anthropic",
  openai: "OpenAI",
  openai_compatible: "OpenAI-compatible",
  chat: "The language model's server",
};

/**
 * Default base URLs, written the way each provider's own SDK expects them:
 * Anthropic's without /v1, OpenAI's with it.
 */
export const DEFAULT_BASE_URL: Record<ApiProvider, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  openai_compatible: "",
};

/** Qwen3-Embedding expects an instruction before queries; models like nomic-embed use "search_query: ". */
export const DEFAULT_QUERY_PREFIX =
  "Instruct: Given a search query, retrieve passages from personal documents (bills, receipts, letters, contracts) that answer it\nQuery: ";

export interface ChatSettings {
  provider: ChatProvider;
  baseUrl: string;
  model: string;
  effort: Effort;
}

export interface EmbeddingSettings {
  provider: EmbeddingProvider;
  baseUrl: string;
  model: string;
  /** Put before search queries (not documents). */
  queryPrefix: string;
  /** Put before document chunks, e.g. "search_document: " for nomic-embed. */
  documentPrefix: string;
}

/** What the server tells the browser about a stored key: never the key itself. */
export interface KeyInfo {
  apiKeySet: boolean;
  /** The last four characters, to tell keys apart. */
  apiKeyHint: string;
}

export interface AiSettingsView {
  chat: ChatSettings & KeyInfo;
  embeddings: EmbeddingSettings & KeyInfo;
  updatedAt: string | null;
}

/**
 * What the settings page sends. apiKey: a new key, "" to remove it, or left
 * out to keep the saved one. A saved key is only kept while the provider and
 * base URL stay the same, so it can't be sent to a different server.
 */
export interface AiSettingsInput {
  chat: ChatSettings & { apiKey?: string };
  embeddings: EmbeddingSettings & { apiKey?: string };
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  ms: number;
}
