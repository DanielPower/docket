import assert from "node:assert/strict";
import { test } from "node:test";

process.env.DATABASE_URL ??= "postgres://localhost/unused";
const { DEFAULT_SETTINGS, chatConfigOf, embeddingConfigOf, mergeSettings, resolveKey, viewOf } = await import("../src/services/settings.ts");

const saved = {
  ...DEFAULT_SETTINGS,
  chat: { provider: "openai_compatible" as const, baseUrl: "http://llama-swap:8080/v1", apiKey: "secret-key-1234", model: "qwen3", effort: "" as const },
};

test("a saved key is kept only for the same provider and server", () => {
  assert.equal(resolveKey(saved.chat, { provider: "openai_compatible", baseUrl: "http://llama-swap:8080/v1/" }), "secret-key-1234");
  assert.equal(resolveKey(saved.chat, { provider: "openai_compatible", baseUrl: "http://evil.example/v1" }), "");
  assert.equal(resolveKey(saved.chat, { provider: "openai", baseUrl: "http://llama-swap:8080/v1" }), "");
  assert.equal(resolveKey(saved.chat, { provider: "openai_compatible", baseUrl: "http://llama-swap:8080/v1", apiKey: "" }), "");
  assert.equal(resolveKey(saved.chat, { provider: "openai", baseUrl: "", apiKey: " sk-new " }), "sk-new");
});

test("the browser never sees a key", () => {
  const v = viewOf(saved);
  assert.equal(JSON.stringify(v).includes("secret-key"), false);
  assert.deepEqual([v.chat.apiKeySet, v.chat.apiKeyHint], [true, "1234"]);
});

test("provider defaults fill in the base URL", () => {
  const s = mergeSettings(saved, { chat: { provider: "anthropic", baseUrl: "", model: "claude-haiku-5-5", effort: "low", apiKey: "k" }, embeddings: DEFAULT_SETTINGS.embeddings });
  assert.equal(chatConfigOf(s)?.baseUrl, "https://api.anthropic.com");
  assert.equal(embeddingConfigOf(s), null);
});

test("embeddings can share the language model's server", () => {
  const s = mergeSettings(saved, {
    chat: { ...saved.chat, apiKey: undefined },
    embeddings: { ...DEFAULT_SETTINGS.embeddings, provider: "chat", model: "qwen3-embedding-4b" },
  });
  const e = embeddingConfigOf(s)!;
  assert.equal(e.baseUrl, "http://llama-swap:8080/v1");
  assert.equal(e.apiKey, "secret-key-1234");
});

test("incomplete settings are refused", () => {
  const emb = DEFAULT_SETTINGS.embeddings;
  assert.throws(() => mergeSettings(saved, { chat: { provider: "openai", baseUrl: "", model: "", effort: "" }, embeddings: emb }), /Choose a language model/);
  assert.throws(() => mergeSettings(saved, { chat: { provider: "openai_compatible", baseUrl: "", model: "m", effort: "" }, embeddings: emb }), /base URL/);
  assert.throws(() => mergeSettings(saved, { chat: { provider: "openai", baseUrl: "ftp://x", model: "m", effort: "" }, embeddings: emb }), /http/);
  assert.throws(
    () => mergeSettings(saved, { chat: { provider: "anthropic", baseUrl: "", model: "m", effort: "" }, embeddings: { ...emb, provider: "chat", model: "e" } }),
    /share/,
  );
});
