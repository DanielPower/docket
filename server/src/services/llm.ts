import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat, betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { DEFAULT_BASE_URL, type ApiProvider, type Effort } from "../shared/aiSettings.ts";
import type { ChatConfig, Connection } from "./settings.ts";

/**
 * One way to call whichever language model is configured. Anthropic goes
 * through its SDK (structured outputs, tool runner, prompt caching, PDF
 * input); OpenAI and OpenAI-compatible servers (llama-swap, llama-server,
 * Ollama, vLLM, LiteLLM, OpenRouter...) through Chat Completions, the API
 * they all share.
 */

export interface SystemBlock {
  text: string;
  /** Stable across calls: worth caching where the provider needs to be told (Anthropic). */
  cache?: boolean;
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>) => Promise<string>;
}

/** Defines a tool with its input type inferred from the schema. */
export const tool = <S extends z.ZodType>(t: LlmTool<S>): LlmTool<S> => t;

export class LlmError extends Error {
  readonly kind: "refusal" | "truncated" | "format" | "api";
  constructor(kind: LlmError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

export interface StructuredRequest<S extends z.ZodType> {
  system: SystemBlock[];
  messages: ChatMessage[];
  schema: S;
  /** Names the output format for OpenAI-style APIs. */
  name: string;
  maxTokens: number;
  /** A PDF to show the model with the last message, where the provider takes one (see pdfInput). */
  pdf?: { data: Buffer; filename: string };
  /** Overrides the configured effort, but only when one is configured (models without effort reject it) and reasoning isn't off. */
  effort?: Exclude<Effort, "" | "none">;
}

export interface ToolRequest {
  system: SystemBlock[];
  messages: ChatMessage[];
  tools: LlmTool[];
  /** Most model calls; a final answer that still wants tools counts as running out. */
  maxSteps: number;
  maxTokens: number;
}

/** Whether the provider can be sent PDFs. OpenAI-compatible servers generally can't. */
export const pdfInput = (cfg: ChatConfig) => cfg.provider !== "openai_compatible";

/** The model's answer, and the model that gave it (Anthropic may fall back to another). */
export interface Structured<T> {
  data: T;
  model: string;
}

export async function structured<S extends z.ZodType>(cfg: ChatConfig, req: StructuredRequest<S>): Promise<Structured<z.infer<S>>> {
  return cfg.provider === "anthropic" ? anthropicStructured(cfg, req) : openaiStructured(cfg, req);
}

export async function runTools(cfg: ChatConfig, req: ToolRequest): Promise<{ text: string; ranOut: boolean }> {
  return cfg.provider === "anthropic" ? anthropicTools(cfg, req) : openaiTools(cfg, req);
}

const effortOf = (cfg: ChatConfig, override?: Exclude<Effort, "" | "none">): Effort =>
  !cfg.effort || cfg.effort === "none" ? cfg.effort : (override ?? cfg.effort);
/** Anthropic has no "off": leave effort out, as for the model default. */
const anthropicEffort = (e: Effort) => (e === "none" ? "" : e);

// ---------------------------------------------------------------------------
// Anthropic

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const clients = new Map<string, Anthropic>();
function anthropicClient(c: Connection): Anthropic {
  const id = `${c.baseUrl}\n${c.apiKey}`;
  let client = clients.get(id);
  if (!client) {
    // Pass everything explicitly so nothing is picked up from the environment.
    client = new Anthropic({ apiKey: c.apiKey || null, authToken: null, baseURL: c.baseUrl });
    clients.clear();
    clients.set(id, client);
  }
  return client;
}

/** Server-side model fallback is an Anthropic API feature; a proxy at another URL may not know it. */
const fallbackOpts = (cfg: ChatConfig) =>
  cfg.baseUrl === DEFAULT_BASE_URL.anthropic ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {};

const anthropicSystem = (system: SystemBlock[]): Anthropic.Beta.BetaTextBlockParam[] =>
  system.map((b) => ({ type: "text", text: b.text, ...(b.cache ? { cache_control: { type: "ephemeral" as const } } : {}) }));

function anthropicMessages(messages: ChatMessage[], pdf?: { data: Buffer }): Anthropic.Beta.BetaMessageParam[] {
  return messages.map((m, i) => {
    if (!pdf || i !== messages.length - 1 || m.role !== "user") return m;
    return {
      role: "user",
      content: [
        { type: "document", source: { type: "base64", media_type: "application/pdf", data: pdf.data.toString("base64") } },
        { type: "text", text: m.content },
      ],
    };
  });
}

/** Anthropic's API errors as short messages, like the other providers'. */
async function anthropicCall<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof Anthropic.APIError && err.status) {
      const body = err.error as { error?: { message?: string } } | undefined;
      throw new LlmError("api", `Anthropic returned ${err.status}${body?.error?.message ? `: ${body.error.message}` : ""}`);
    }
    throw err;
  }
}

function checkAnthropicStop(res: { stop_reason: string | null; stop_details?: { category?: string | null } | null }) {
  if (res.stop_reason === "refusal") {
    throw new LlmError("refusal", `The model declined this request${res.stop_details?.category ? ` (${res.stop_details.category})` : ""}.`);
  }
  if (res.stop_reason === "max_tokens") throw new LlmError("truncated", "The model's answer was cut off.");
}

async function anthropicStructured<S extends z.ZodType>(cfg: ChatConfig, req: StructuredRequest<S>): Promise<Structured<z.infer<S>>> {
  const effort = anthropicEffort(effortOf(cfg, req.effort));
  const res = await anthropicCall(() => anthropicClient(cfg).beta.messages.parse({
    model: cfg.model,
    max_tokens: req.maxTokens,
    ...fallbackOpts(cfg),
    output_config: { ...(effort ? { effort } : {}), format: betaZodOutputFormat(req.schema) },
    system: anthropicSystem(req.system),
    messages: anthropicMessages(req.messages, req.pdf),
  }));
  checkAnthropicStop(res);
  if (!res.parsed_output) throw new LlmError("format", "The model's answer did not match the expected format.");
  return { data: res.parsed_output as z.infer<S>, model: res.model };
}

async function anthropicTools(cfg: ChatConfig, req: ToolRequest): Promise<{ text: string; ranOut: boolean }> {
  const effort = anthropicEffort(effortOf(cfg));
  const final = await anthropicCall(async () => await anthropicClient(cfg).beta.messages.toolRunner({
    model: cfg.model,
    max_tokens: req.maxTokens,
    max_iterations: req.maxSteps,
    // Resend the (short) history each turn instead of keeping a server-side
    // thread, so document text isn't stored with the API between turns.
    thread: false,
    ...fallbackOpts(cfg),
    ...(effort ? { output_config: { effort } } : {}),
    system: anthropicSystem(req.system),
    tools: req.tools.map((t) => betaZodTool({ name: t.name, description: t.description, inputSchema: t.schema, run: t.run })),
    messages: anthropicMessages(req.messages),
  }));
  checkAnthropicStop(final);
  const text = final.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  return { text, ranOut: final.stop_reason === "tool_use" };
}

// ---------------------------------------------------------------------------
// OpenAI Chat Completions (OpenAI and compatible servers)

/** JSON Schema for a zod schema, in the strict form OpenAI structured outputs accept. */
export function jsonSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<string, unknown>;
  return rest;
}

/** OpenAI's reasoning_effort stops at high. */
const OPENAI_EFFORT: Record<Exclude<Effort, "" | "none">, string> = { low: "low", medium: "medium", high: "high", xhigh: "high", max: "high" };

/**
 * How to ask for no reasoning. OpenAI takes reasoning_effort "none". Local
 * servers (llama.cpp, vLLM) switch thinking off in the chat template, the
 * convention for Qwen3 and similar models; many reject unknown effort values.
 */
const noReasoning = (cfg: ChatConfig) =>
  cfg.provider === "openai" ? { reasoning_effort: "none" } : { chat_template_kwargs: { enable_thinking: false } };

type OpenAIMessage =
  | { role: "system" | "user"; content: string | Array<Record<string, unknown>> }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

interface OpenAIToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface OpenAIChoice {
  finish_reason: string | null;
  message: { content: string | null; refusal?: string | null; tool_calls?: OpenAIToolCall[] };
}

export const authHeaders = (apiKey: string): Record<string, string> => (apiKey ? { authorization: `Bearer ${apiKey}` } : {});

/** Turns an error response into a short message that says who answered. */
export async function apiError(res: Response, who: string): Promise<LlmError> {
  let detail = (await res.text()).slice(0, 400);
  try {
    const j = JSON.parse(detail) as { error?: { message?: string } | string; message?: string };
    detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? detail;
  } catch {
    /* not JSON */
  }
  return new LlmError("api", `${who} returned ${res.status}${detail ? `: ${detail}` : ""}`);
}

export function openaiBody(cfg: ChatConfig, messages: OpenAIMessage[], maxTokens: number, effort: Effort): Record<string, unknown> {
  return {
    model: cfg.model,
    messages,
    // OpenAI's newer models only take max_completion_tokens; local servers know max_tokens.
    ...(cfg.provider === "openai" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens }),
    ...(effort === "none" ? noReasoning(cfg) : effort ? { reasoning_effort: OPENAI_EFFORT[effort] } : {}),
  };
}

async function chatCompletion(cfg: ChatConfig, body: Record<string, unknown>): Promise<OpenAIChoice & { model: string }> {
  const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", ...authHeaders(cfg.apiKey) },
    body: JSON.stringify(body),
    // A local server may need to load the model first.
    signal: AbortSignal.timeout(10 * 60_000),
  });
  if (!res.ok) throw await apiError(res, "The language model API");
  const json = (await res.json()) as { choices?: OpenAIChoice[]; model?: string };
  const choice = json.choices?.[0];
  if (!choice) throw new LlmError("api", "The language model API returned no answer.");
  if (choice.message.refusal) throw new LlmError("refusal", `The model declined this request: ${choice.message.refusal}`);
  if (choice.finish_reason === "length") throw new LlmError("truncated", "The model's answer was cut off.");
  return { ...choice, model: json.model || cfg.model };
}

function openaiMessages(system: SystemBlock[], messages: ChatMessage[], pdf?: { data: Buffer; filename: string }): OpenAIMessage[] {
  // One system message: some local chat templates reject more than one.
  const out: OpenAIMessage[] = system.length ? [{ role: "system", content: system.map((b) => b.text).join("\n\n") }] : [];
  messages.forEach((m, i) => {
    if (pdf && i === messages.length - 1 && m.role === "user") {
      out.push({
        role: "user",
        content: [
          { type: "file", file: { filename: pdf.filename, file_data: `data:application/pdf;base64,${pdf.data.toString("base64")}` } },
          { type: "text", text: m.content },
        ],
      });
    } else out.push(m);
  });
  return out;
}

/**
 * The JSON in a model's answer. Local reasoning models may put their thinking
 * in <think> tags before it, and some wrap JSON in a code fence.
 */
export function extractJson(text: string): unknown {
  let t = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fence) t = fence[1];
  return JSON.parse(t);
}

async function openaiStructured<S extends z.ZodType>(cfg: ChatConfig, req: StructuredRequest<S>): Promise<Structured<z.infer<S>>> {
  const choice = await chatCompletion(cfg, {
    ...openaiBody(cfg, openaiMessages(req.system, req.messages, pdfInput(cfg) ? req.pdf : undefined), req.maxTokens, effortOf(cfg, req.effort)),
    response_format: { type: "json_schema", json_schema: { name: req.name, strict: true, schema: jsonSchema(req.schema) } },
  });
  let parsed: unknown;
  try {
    parsed = extractJson(choice.message.content ?? "");
  } catch {
    throw new LlmError("format", "The model's answer wasn't JSON. Check that the server supports structured outputs (response_format json_schema).");
  }
  const result = req.schema.safeParse(parsed);
  if (!result.success) throw new LlmError("format", "The model's answer did not match the expected format.");
  return { data: result.data, model: choice.model };
}

async function openaiTools(cfg: ChatConfig, req: ToolRequest): Promise<{ text: string; ranOut: boolean }> {
  const messages = openaiMessages(req.system, req.messages);
  const tools = req.tools.map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: jsonSchema(t.schema), ...(cfg.provider === "openai" ? { strict: true } : {}) },
  }));
  const byName = new Map(req.tools.map((t) => [t.name, t]));
  for (let step = 1; ; step++) {
    const choice = await chatCompletion(cfg, { ...openaiBody(cfg, messages, req.maxTokens, effortOf(cfg)), tools });
    const calls = choice.message.tool_calls ?? [];
    const text = (choice.message.content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    if (!calls.length) return { text, ranOut: false };
    if (step >= req.maxSteps) return { text, ranOut: true };
    messages.push({ role: "assistant", content: choice.message.content, tool_calls: calls });
    for (const call of calls) {
      const t = byName.get(call.function.name);
      let out: string;
      try {
        if (!t) throw new Error(`There is no tool called ${call.function.name}.`);
        const input = t.schema.parse(JSON.parse(call.function.arguments || "{}"));
        out = await t.run(input);
      } catch (err) {
        out = JSON.stringify({ error: err instanceof z.ZodError ? `Invalid input: ${err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}` : (err as Error).message });
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: out });
    }
  }
}

// ---------------------------------------------------------------------------
// Listing models, for the settings page

export async function listModels(c: Connection): Promise<string[]> {
  if (c.provider === "anthropic") {
    const ids: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await fetch(`${c.baseUrl}/v1/models?limit=1000${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, {
        headers: { "x-api-key": c.apiKey, "anthropic-version": "2023-06-01" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw await apiError(res, "Anthropic");
      const j = (await res.json()) as { data?: Array<{ id: string }>; has_more?: boolean; last_id?: string };
      ids.push(...(j.data ?? []).map((m) => m.id));
      if (!j.has_more || !j.last_id) break;
      after = j.last_id;
    }
    // Anthropic lists newest first, which is the useful order.
    return ids;
  }
  const res = await fetch(`${c.baseUrl}/models`, { headers: authHeaders(c.apiKey), signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw await apiError(res, c.provider === "openai" ? "OpenAI" : "The server");
  const j = (await res.json()) as { data?: Array<{ id: string }> };
  if (!Array.isArray(j.data)) throw new LlmError("api", "The server's model list wasn't in the OpenAI format.");
  return j.data.map((m) => m.id).sort((a, b) => a.localeCompare(b));
}

export const providerName = (p: ApiProvider) => (p === "anthropic" ? "Anthropic" : p === "openai" ? "OpenAI" : "the server");
