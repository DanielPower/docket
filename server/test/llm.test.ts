import assert from "node:assert/strict";
import http from "node:http";
import { after, before, test } from "node:test";
import { z } from "zod";

// llm.ts and settings.ts load config, which needs a database URL; nothing here connects.
process.env.DATABASE_URL ??= "postgres://localhost/unused";
const { extractJson, jsonSchema, listModels, runTools, structured, tool, LlmError } = await import("../src/services/llm.ts");

// A fake OpenAI-compatible server that answers from a script and records requests.
const requests: Array<Record<string, unknown>> = [];
let replies: Array<Record<string, unknown>> = [];
let server: http.Server;
let baseUrl = "";

before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "qwen3" }, { id: "gemma" }] }));
      requests.push({ ...JSON.parse(body), auth: req.headers.authorization });
      res.end(JSON.stringify({ model: "qwen3", choices: [replies.shift()] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => server.close());

const cfg = () => ({ provider: "openai_compatible" as const, baseUrl, apiKey: "", model: "qwen3", effort: "" as const });
const say = (content: string, finish = "stop") => ({ finish_reason: finish, message: { content } });

test("jsonSchema is strict: every property required, no extra properties, no $schema", () => {
  const s = jsonSchema(z.object({ a: z.string().nullable(), b: z.array(z.object({ c: z.number() })) }));
  assert.equal(s.$schema, undefined);
  assert.deepEqual(s.required, ["a", "b"]);
  assert.equal(s.additionalProperties, false);
});

test("extractJson skips <think> blocks and code fences", () => {
  assert.deepEqual(extractJson('<think>hmm {"x":2}</think>\n```json\n{"x":1}\n```'), { x: 1 });
});

test("structured output over Chat Completions", async () => {
  replies = [say('{"answer":"ok"}')];
  requests.length = 0;
  const r = await structured(cfg(), {
    name: "t",
    schema: z.object({ answer: z.string() }),
    maxTokens: 100,
    system: [{ text: "a" }, { text: "b", cache: true }],
    messages: [{ role: "user", content: "hi" }],
    pdf: { data: Buffer.from("%PDF"), filename: "x.pdf" },
    effort: "low",
  });
  assert.deepEqual(r, { data: { answer: "ok" }, model: "qwen3" });
  const req = requests[0] as { messages: Array<{ role: string; content: unknown }>; response_format: { type: string }; max_tokens: number; reasoning_effort?: string; auth?: string };
  // One system message; no PDF for a compatible server; no effort unless one is configured; no key, no header.
  assert.deepEqual(req.messages, [{ role: "system", content: "a\n\nb" }, { role: "user", content: "hi" }]);
  assert.equal(req.response_format.type, "json_schema");
  assert.equal(req.max_tokens, 100);
  assert.equal(req.reasoning_effort, undefined);
  assert.equal(req.auth, undefined);
});

test("OpenAI gets max_completion_tokens, the effort, the key and the PDF", async () => {
  replies = [say('{"answer":"ok"}')];
  requests.length = 0;
  await structured({ ...cfg(), provider: "openai", apiKey: "sk-test", effort: "max" }, {
    name: "t",
    schema: z.object({ answer: z.string() }),
    maxTokens: 100,
    system: [],
    messages: [{ role: "user", content: "hi" }],
    pdf: { data: Buffer.from("%PDF"), filename: "x.pdf" },
  });
  const req = requests[0] as { messages: Array<{ content: Array<{ type: string }> }>; max_completion_tokens: number; reasoning_effort: string; auth: string };
  assert.equal(req.max_completion_tokens, 100);
  assert.equal(req.reasoning_effort, "high");
  assert.equal(req.auth, "Bearer sk-test");
  assert.deepEqual(req.messages[0].content.map((c) => c.type), ["file", "text"]);
});

test("a cut-off or malformed answer is an LlmError", async () => {
  const req = { name: "t", schema: z.object({ answer: z.string() }), maxTokens: 10, system: [], messages: [{ role: "user" as const, content: "hi" }] };
  replies = [say('{"answ', "length")];
  await assert.rejects(structured(cfg(), req), (e) => e instanceof LlmError && e.kind === "truncated");
  replies = [say('{"other":1}')];
  await assert.rejects(structured(cfg(), req), (e) => e instanceof LlmError && e.kind === "format");
});

test("tool loop runs tools, reports bad input to the model, and stops at maxSteps", async () => {
  const seen: string[] = [];
  const echo = tool({ name: "echo", description: "", schema: z.object({ text: z.string() }), run: async ({ text }) => (seen.push(text), `echo ${text}`) });
  const call = (id: string, args: string) => ({ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id, type: "function", function: { name: "echo", arguments: args } }] } });
  replies = [call("1", '{"text":"a"}'), call("2", '{"nope":1}'), say("done [[doc:x]]")];
  requests.length = 0;
  const r = await runTools(cfg(), { system: [{ text: "s" }], messages: [{ role: "user", content: "q" }], tools: [echo], maxSteps: 5, maxTokens: 100 });
  assert.deepEqual(r, { text: "done [[doc:x]]", ranOut: false });
  assert.deepEqual(seen, ["a"]);
  const last = requests[2] as { messages: Array<{ role: string; content: string }> };
  assert.match(last.messages.at(-1)!.content, /Invalid input/);

  replies = [call("1", '{"text":"a"}'), call("2", '{"text":"b"}')];
  const r2 = await runTools(cfg(), { system: [], messages: [{ role: "user", content: "q" }], tools: [echo], maxSteps: 2, maxTokens: 100 });
  assert.equal(r2.ranOut, true);
});

test("lists an OpenAI-compatible server's models", async () => {
  assert.deepEqual(await listModels({ provider: "openai_compatible", baseUrl, apiKey: "" }), ["gemma", "qwen3"]);
});

test("effort off: thinking off in the chat template locally, reasoning_effort none on OpenAI, never overridden", async () => {
  const req = { name: "t", schema: z.object({ answer: z.string() }), maxTokens: 10, system: [], messages: [{ role: "user" as const, content: "hi" }], effort: "low" as const };
  replies = [say('{"answer":"ok"}'), say('{"answer":"ok"}')];
  requests.length = 0;
  await structured({ ...cfg(), effort: "none" }, req);
  await structured({ ...cfg(), provider: "openai", effort: "none" }, req);
  assert.deepEqual(requests[0].chat_template_kwargs, { enable_thinking: false });
  assert.equal(requests[0].reasoning_effort, undefined);
  assert.equal(requests[1].reasoning_effort, "none");
  assert.equal(requests[1].chat_template_kwargs, undefined);
});
