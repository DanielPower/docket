import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.ts";
import { testEmbeddings } from "../services/embeddings.ts";
import { listModels, structured } from "../services/llm.ts";
import {
  aiSettings,
  AiSettingsInputSchema,
  effectiveBaseUrl,
  resolveKey,
  saveAiSettings,
  viewOf,
  type ChatConfig,
  type Connection,
} from "../services/settings.ts";
import type { AiSettingsInput, ConnectionTest } from "../shared/aiSettings.ts";

/**
 * The connection a section of the settings page describes, before it's saved:
 * models can be listed and connections tested while the owner is still
 * filling in the form. A saved key is used only for the server it was saved for.
 */
function draftConnection(target: "chat" | "embeddings", input: AiSettingsInput): Connection {
  const saved = aiSettings();
  const chat = input.chat;
  const chatConn = (): Connection => {
    if (chat.provider === "off") throw new HttpError(400, "Choose a provider first.");
    const baseUrl = effectiveBaseUrl(chat.provider, chat.baseUrl);
    if (!baseUrl) throw new HttpError(400, "Enter the server's base URL first.");
    return { provider: chat.provider, baseUrl, apiKey: resolveKey(saved.chat, chat) };
  };
  if (target === "chat") return chatConn();
  const e = input.embeddings;
  if (e.provider === "off") throw new HttpError(400, "Choose a provider first.");
  if (e.provider === "chat") {
    const c = chatConn();
    if (c.provider === "anthropic") throw new HttpError(400, "Anthropic doesn't offer embedding models.");
    return c;
  }
  const baseUrl = effectiveBaseUrl(e.provider, e.baseUrl);
  if (!baseUrl) throw new HttpError(400, "Enter the server's base URL first.");
  return { provider: e.provider, baseUrl, apiKey: resolveKey(saved.embeddings, e) };
}

const Draft = z.object({ target: z.enum(["chat", "embeddings"]), settings: AiSettingsInputSchema });

async function timed(fn: () => Promise<string>): Promise<ConnectionTest> {
  const start = Date.now();
  try {
    return { ok: true, message: await fn(), ms: Date.now() - start };
  } catch (err) {
    const e = err as Error & { cause?: { message?: string } };
    // fetch hides why a connection failed in `cause`.
    const message = e.message === "fetch failed" && e.cause?.message ? `Can't connect: ${e.cause.message}` : e.message;
    return { ok: false, message, ms: Date.now() - start };
  }
}

export async function settingsRoutes(app: FastifyInstance) {
  app.get("/api/settings/ai", async () => viewOf(aiSettings()));

  app.put("/api/settings/ai", async (req) => saveAiSettings(AiSettingsInputSchema.parse(req.body)));

  /** Models the provider offers, for the model picker. */
  app.post("/api/settings/ai/models", async (req) => {
    const { target, settings } = Draft.parse(req.body);
    const conn = draftConnection(target, settings);
    try {
      return { models: await listModels(conn) };
    } catch (err) {
      const e = err as Error & { cause?: { message?: string } };
      throw new HttpError(502, e.message === "fetch failed" && e.cause?.message ? `Can't connect: ${e.cause.message}` : e.message);
    }
  });

  /**
   * Tries the settings as filled in: a tiny structured answer from the
   * language model (the kind every AI feature needs), or one embedding.
   */
  app.post("/api/settings/ai/test", async (req): Promise<ConnectionTest> => {
    const { target, settings } = Draft.parse(req.body);
    const conn = draftConnection(target, settings);
    if (target === "chat") {
      const model = settings.chat.model.trim();
      if (!model) throw new HttpError(400, "Choose a model first.");
      const cfg: ChatConfig = { ...conn, model, effort: settings.chat.effort };
      return timed(async () => {
        const r = await structured(cfg, {
          name: "connection_test",
          schema: z.object({ answer: z.string() }),
          maxTokens: 4000,
          system: [{ text: "You are checking that a connection works. Answer briefly." }],
          messages: [{ role: "user", content: 'Reply with the answer "ok".' }],
        });
        return `${r.model} answered in the expected format.`;
      });
    }
    const model = settings.embeddings.model.trim();
    if (!model) throw new HttpError(400, "Choose a model first.");
    return timed(async () => {
      const dims = await testEmbeddings({ baseUrl: conn.baseUrl, apiKey: conn.apiKey, model, queryPrefix: settings.embeddings.queryPrefix, documentPrefix: "" });
      return `${model} returned a ${dims}-dimension embedding.`;
    });
  });
}
