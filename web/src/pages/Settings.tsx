import { useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { cx } from "../cx";
import { useAppData } from "../data";
import ui from "../ui.module.css";
import styles from "./Settings.module.css";
import {
  CHAT_PROVIDERS,
  DEFAULT_BASE_URL,
  EMBEDDING_PROVIDERS,
  PROVIDER_LABELS,
  type AiSettingsInput,
  type AiSettingsView,
  type ChatProvider,
  type ConnectionTest,
  type Effort,
  type EmbeddingProvider,
} from "../../../server/src/shared/aiSettings.ts";

type Target = "chat" | "embeddings";

/** What the owner typed in a key field: nothing (keep the saved key), a new key, or "remove". */
interface KeyEdit {
  value: string;
  remove: boolean;
}

const EFFORT_LABELS: Record<Effort, string> = { "": "Not sent (model default)", none: "Off (no reasoning)", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
/** OpenAI-style APIs can turn reasoning off and stop at high; Anthropic has no off. */
const effortsFor = (p: ChatProvider): Effort[] => (p === "anthropic" ? ["", "low", "medium", "high", "xhigh", "max"] : ["", "none", "low", "medium", "high"]);

const MODEL_PLACEHOLDER: Record<string, string> = {
  anthropic: "claude-sonnet-5-5",
  openai: "gpt-5.5",
  openai_compatible: "The model name the server knows",
};

function formOf(v: AiSettingsView): AiSettingsInput {
  const { apiKeySet: _a, apiKeyHint: _b, ...chat } = v.chat;
  const { apiKeySet: _c, apiKeyHint: _d, ...embeddings } = v.embeddings;
  return { chat, embeddings };
}

const sameServer = (a: { provider: string; baseUrl: string }, b: { provider: string; baseUrl: string }) =>
  a.provider === b.provider && a.baseUrl.trim().replace(/\/+$/, "") === b.baseUrl.trim().replace(/\/+$/, "");

/** AI providers: the language model, and the embedding model behind search by meaning. */
export function SettingsPage() {
  const { status, refresh, toast } = useAppData();
  const [saved, setSaved] = useState<AiSettingsView | null>(null);
  const [form, setForm] = useState<AiSettingsInput | null>(null);
  const [keys, setKeys] = useState<Record<Target, KeyEdit>>({ chat: { value: "", remove: false }, embeddings: { value: "", remove: false } });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.aiSettings().then((v) => { setSaved(v); setForm(formOf(v)); }).catch((e) => toast((e as Error).message, "error"));
  }, [toast]);

  /** The form as the server takes it: a key only when one was typed or removed. */
  const input = useMemo<AiSettingsInput | null>(() => {
    if (!form) return null;
    const key = (k: KeyEdit) => (k.remove ? { apiKey: "" } : k.value.trim() ? { apiKey: k.value.trim() } : {});
    return { chat: { ...form.chat, ...key(keys.chat) }, embeddings: { ...form.embeddings, ...key(keys.embeddings) } };
  }, [form, keys]);

  if (!saved || !form || !input) return <div className={cx(ui.page, ui.narrow)}><p className={ui.muted}>Loading…</p></div>;

  const dirty = JSON.stringify(input) !== JSON.stringify(formOf(saved));
  const setChat = (patch: Partial<AiSettingsInput["chat"]>) => setForm({ ...form, chat: { ...form.chat, ...patch } });
  const setEmb = (patch: Partial<AiSettingsInput["embeddings"]>) => setForm({ ...form, embeddings: { ...form.embeddings, ...patch } });
  const setKey = (t: Target, k: KeyEdit) => setKeys({ ...keys, [t]: k });

  const save = async () => {
    setSaving(true);
    try {
      const v = await api.saveAiSettings(input);
      setSaved(v);
      setForm(formOf(v));
      setKeys({ chat: { value: "", remove: false }, embeddings: { value: "", remove: false } });
      toast("Settings saved");
      await refresh();
      // Search by meaning checks the new settings in the background.
      setTimeout(() => void refresh(), 2000);
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setSaving(false);
    }
  };

  const chat = form.chat;
  const emb = form.embeddings;
  const chatShareable = chat.provider === "openai" || chat.provider === "openai_compatible";
  const sem = status?.semantic;
  /** Hosted providers need a key before they'll even list models. */
  const keyMissing = (t: Target, provider: string, sameAsSaved: boolean) =>
    (provider === "anthropic" || provider === "openai") && !keys[t].value.trim() && !(saved[t].apiKeySet && sameAsSaved && !keys[t].remove);
  const chatNeedsKey = keyMissing("chat", chat.provider, sameServer(saved.chat, chat));
  const embNeedsKey = emb.provider === "chat" ? chatNeedsKey : keyMissing("embeddings", emb.provider, sameServer(saved.embeddings, emb));

  const discard = () => {
    setForm(formOf(saved));
    setKeys({ chat: { value: "", remove: false }, embeddings: { value: "", remove: false } });
  };
  const actions = (
    <>
      {dirty && <button onClick={discard}>Discard</button>}
      <button className={ui.primary} disabled={!dirty || saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
    </>
  );

  return (
    <div className={cx(ui.page, ui.narrow)}>
      <div className={ui.pageHead}>
        <h2>Settings</h2>
        <p>The AI services Docket uses. API keys stay on the server.</p>
        <span className={ui.spacer} />
        <div className={styles.headActions}>{actions}</div>
      </div>

      <section className={styles.section}>
        <h3 className={styles.title}>Language model</h3>
        <p className={styles.intro}>Reads new documents and proposes how to file them, answers questions in Ask, and designs components.</p>
        <dl className={cx(ui.kv, styles.panel)}>
          <dt>Status</dt>
          <dd className={styles.field}>{status?.ai ? <span className={styles.line}>On · <span className={ui.mono}>{status.model}</span></span> : <span className={cx(styles.line, ui.muted)}>Off</span>}</dd>
          <dt><label htmlFor="chat-provider">Provider</label></dt>
          <dd className={styles.field}>
            <select
              id="chat-provider"
              className={styles.control}
              value={chat.provider}
              onChange={(e) => {
                const provider = e.target.value as ChatProvider;
                const shared = emb.provider === "chat" && provider !== "openai" && provider !== "openai_compatible";
                setForm({
                  chat: { ...chat, provider, baseUrl: "", model: "", effort: effortsFor(provider).includes(chat.effort) ? chat.effort : "" },
                  // Anthropic has no embedding models, so embeddings can't share its connection.
                  embeddings: shared ? { ...emb, provider: "off", model: "" } : emb,
                });
              }}
            >
              {CHAT_PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABELS[p]}</option>)}
            </select>
          </dd>
          {chat.provider !== "off" && (
            <>
              <BaseUrlRow id="chat-url" provider={chat.provider} value={chat.baseUrl} onChange={(baseUrl) => setChat({ baseUrl })} />
              <KeyRow
                id="chat-key"
                provider={chat.provider}
                edit={keys.chat}
                onChange={(k) => setKey("chat", k)}
                saved={saved.chat}
                sameServer={sameServer(saved.chat, chat)}
              />
              <ModelRow id="chat-model" target="chat" needsKey={chatNeedsKey} input={input} value={chat.model} onChange={(model) => setChat({ model })} placeholder={MODEL_PLACEHOLDER[chat.provider]} />
              <dt><label htmlFor="chat-effort">Effort</label></dt>
              <dd className={styles.field}>
                <select id="chat-effort" className={styles.control} value={chat.effort} onChange={(e) => setChat({ effort: e.target.value as Effort })}>
                  {effortsFor(chat.provider).map((x) => <option key={x} value={x}>{EFFORT_LABELS[x]}</option>)}
                </select>
                <span className={styles.note}>
                  {chat.provider === "anthropic"
                    ? "How hard the model thinks. Not sent leaves it to the model; some models reject it."
                    : chat.provider === "openai"
                      ? "How hard a reasoning model thinks. Off sends reasoning_effort none. Not sent suits models that don't reason, which reject it."
                      : "Off switches thinking off in the chat template (enable_thinking: false), as Qwen3 and similar models on llama.cpp or vLLM expect. Not sent leaves it to the model."}
                </span>
              </dd>
              <TestRow target="chat" input={input} disabled={!chat.model.trim()} />
            </>
          )}
        </dl>
      </section>

      <section className={styles.section}>
        <h3 className={styles.title}>Search by meaning</h3>
        <p className={styles.intro}>
          An embedding model lets search find documents by what they mean, not only the words in them. It needs an OpenAI-compatible
          embeddings API and the pgvector extension in the database. Changing the model indexes every document again.
        </p>
        <dl className={cx(ui.kv, styles.panel)}>
          <dt>Status</dt>
          <dd className={styles.field}>
            {!sem?.configured ? (
              <span className={cx(styles.line, ui.muted)}>Off</span>
            ) : sem.available ? (
              <span className={styles.line}>On · <span className={ui.mono}>{sem.model}</span>{sem.pending > 0 && <span className={ui.muted}> · {sem.pending} document{sem.pending === 1 ? "" : "s"} left to index</span>}</span>
            ) : (
              <span className={cx(styles.line, styles.bad)}>Not working: {sem.reason}</span>
            )}
          </dd>
          <dt><label htmlFor="emb-provider">Provider</label></dt>
          <dd className={styles.field}>
            <select
              id="emb-provider"
              className={styles.control}
              value={emb.provider}
              onChange={(e) => setEmb({ provider: e.target.value as EmbeddingProvider, baseUrl: "", model: "" })}
            >
              {EMBEDDING_PROVIDERS.map((p) => (
                <option key={p} value={p} disabled={p === "chat" && !chatShareable}>
                  {PROVIDER_LABELS[p]}
                </option>
              ))}
            </select>
          </dd>
          {emb.provider === "chat" && (
            <>
              <dt>Server</dt>
              <dd className={styles.field}>
                <span className={cx(styles.note, styles.line)}>
                  Uses <span className={ui.mono}>{chat.baseUrl || DEFAULT_BASE_URL[chat.provider as "openai"] || "the language model's server"}</span> and its key.
                </span>
              </dd>
            </>
          )}
          {(emb.provider === "openai" || emb.provider === "openai_compatible") && (
            <>
              <BaseUrlRow id="emb-url" provider={emb.provider} value={emb.baseUrl} onChange={(baseUrl) => setEmb({ baseUrl })} />
              <KeyRow
                id="emb-key"
                provider={emb.provider}
                edit={keys.embeddings}
                onChange={(k) => setKey("embeddings", k)}
                saved={saved.embeddings}
                sameServer={sameServer(saved.embeddings, emb)}
              />
            </>
          )}
          {emb.provider !== "off" && (
            <>
              <ModelRow
                id="emb-model"
                target="embeddings"
                needsKey={embNeedsKey}
                input={input}
                value={emb.model}
                onChange={(model) => setEmb({ model })}
                placeholder={emb.provider === "openai" ? "text-embedding-3-small" : "qwen3-embedding-4b"}
              />
              <dt><label htmlFor="emb-qp">Query prefix</label></dt>
              <dd className={styles.field}>
                <textarea id="emb-qp" rows={2} className={styles.monoInput} value={emb.queryPrefix} onChange={(e) => setEmb({ queryPrefix: e.target.value })} />
                <span className={styles.note}>Put before search queries. The default suits Qwen3-Embedding; nomic-embed wants <span className={ui.mono}>search_query: </span>, most others nothing.</span>
              </dd>
              <dt><label htmlFor="emb-dp">Document prefix</label></dt>
              <dd className={styles.field}>
                <input id="emb-dp" className={styles.monoInput} value={emb.documentPrefix} onChange={(e) => setEmb({ documentPrefix: e.target.value })} />
                <span className={styles.note}>Put before document text, e.g. <span className={ui.mono}>search_document: </span> for nomic-embed.</span>
              </dd>
              <TestRow target="embeddings" input={input} disabled={!emb.model.trim()} />
            </>
          )}
        </dl>
      </section>
      {/* Phones: the header's Save is out of reach while editing lower down. */}
      {dirty && <div className={styles.saveBar}><span className={ui.muted}>Unsaved changes</span><span className={ui.spacer} />{actions}</div>}
    </div>
  );
}

function BaseUrlRow(props: { id: string; provider: "anthropic" | "openai" | "openai_compatible"; value: string; onChange: (v: string) => void }) {
  const def = DEFAULT_BASE_URL[props.provider];
  return (
    <>
      <dt><label htmlFor={props.id}>Base URL</label></dt>
      <dd className={styles.field}>
        <input
          id={props.id}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={props.value}
          placeholder={def || "http://llama-swap:8080/v1"}
          onChange={(e) => props.onChange(e.target.value)}
        />
        {props.provider === "openai_compatible" ? (
          <span className={styles.note}>Up to and including <span className={ui.mono}>/v1</span>. Works with llama-swap, llama-server, Ollama, vLLM, LiteLLM, OpenRouter and the like.</span>
        ) : (
          <span className={styles.note}>Leave empty for {def}. Set it to go through a proxy or gateway.</span>
        )}
      </dd>
    </>
  );
}

function KeyRow(props: {
  id: string;
  provider: string;
  edit: KeyEdit;
  onChange: (k: KeyEdit) => void;
  saved: { apiKeySet: boolean; apiKeyHint: string };
  /** The provider and URL are the ones the saved key belongs to. */
  sameServer: boolean;
}) {
  const { edit, saved } = props;
  const kept = saved.apiKeySet && props.sameServer && !edit.remove;
  const placeholder = kept
    ? `Saved${saved.apiKeyHint ? ` (…${saved.apiKeyHint})` : ""}`
    : props.provider === "openai_compatible" ? "Only if the server needs one" : "Required";
  let note: ReactNode = null;
  if (saved.apiKeySet && !props.sameServer && !edit.value) note = "The saved key belongs to another server, so it won't be sent here. Enter the key for this one.";
  else if (edit.remove) note = "The saved key will be removed when you save.";
  return (
    <>
      <dt><label htmlFor={props.id}>API key</label></dt>
      <dd className={styles.field}>
        <div className={styles.inputRow}>
          <input
            id={props.id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={edit.value}
            placeholder={placeholder}
            onChange={(e) => props.onChange({ value: e.target.value, remove: false })}
          />
          {kept && !edit.value && <button className={cx(ui.ghost, ui.compact)} onClick={() => props.onChange({ value: "", remove: true })}>Remove</button>}
          {edit.remove && <button className={cx(ui.ghost, ui.compact)} onClick={() => props.onChange({ value: "", remove: false })}>Keep</button>}
        </div>
        {note && <span className={styles.note}>{note}</span>}
      </dd>
    </>
  );
}

/** A model name with suggestions from the provider's model list, loaded once the connection is filled in. */
function ModelRow(props: { id: string; target: Target; needsKey: boolean; input: AiSettingsInput; value: string; onChange: (v: string) => void; placeholder: string }) {
  const [models, setModels] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const section = props.input[props.target];
  // Reload when anything that decides the connection changes, not the model itself.
  const conn = JSON.stringify(
    props.target === "chat"
      ? [section.provider, section.baseUrl, section.apiKey]
      : [section.provider, section.baseUrl, section.apiKey, ...(section.provider === "chat" ? [props.input.chat.provider, props.input.chat.baseUrl, props.input.chat.apiKey] : [])],
  );
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (props.needsKey) {
      setModels(null);
      setError(null);
      return;
    }
    let live = true;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .listModels(props.target, props.input)
        .then((r) => { if (live) { setModels(r.models); setError(null); } })
        .catch((e) => { if (live) { setModels(null); setError((e as Error).message); } })
        .finally(() => live && setLoading(false));
    }, 400);
    return () => { live = false; clearTimeout(t); };
    // props.input is read through conn on purpose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conn, nonce, props.target, props.needsKey]);

  // Group the list: embedding models are the likely ones for embeddings, the rest for the language model.
  const groups = useMemo(() => {
    if (!models) return null;
    const isEmb = (m: string) => /embed/i.test(m);
    const likely = models.filter((m) => (props.target === "embeddings") === isEmb(m));
    const other = models.filter((m) => (props.target === "embeddings") !== isEmb(m));
    return { likely, other };
  }, [models, props.target]);

  const value = props.value.trim();
  const listed = !!models?.includes(value);
  // Typing a name is for models the server doesn't list (or when the list can't load).
  const [typing, setTyping] = useState(false);
  const custom = !models?.length || typing || (!!value && !listed);
  const CUSTOM = "\u0000custom";

  return (
    <>
      <dt><label htmlFor={props.id}>Model</label></dt>
      <dd className={styles.field}>
        <div className={styles.inputRow}>
          {custom ? (
            <input
              id={props.id}
              className={styles.monoInput}
              autoComplete="off"
              spellCheck={false}
              value={props.value}
              placeholder={props.placeholder}
              onChange={(e) => props.onChange(e.target.value)}
            />
          ) : (
            <select
              id={props.id}
              className={styles.monoInput}
              value={value}
              onChange={(e) => {
                if (e.target.value === CUSTOM) {
                  setTyping(true);
                  props.onChange("");
                } else props.onChange(e.target.value);
              }}
            >
              <option value="" disabled>Choose a model…</option>
              {groups && groups.other.length > 0 && groups.likely.length > 0 ? (
                <>
                  <optgroup label={props.target === "embeddings" ? "Embedding models" : "Models"}>
                    {groups.likely.map((m) => <option key={m} value={m}>{m}</option>)}
                  </optgroup>
                  <optgroup label="Other models">
                    {groups.other.map((m) => <option key={m} value={m}>{m}</option>)}
                  </optgroup>
                </>
              ) : (
                models!.map((m) => <option key={m} value={m}>{m}</option>)
              )}
              <option value={CUSTOM}>Another model (type its name)…</option>
            </select>
          )}
          <button
            className={cx(ui.icon, styles.spin, loading && styles.spinning)}
            disabled={loading || props.needsKey}
            onClick={() => setNonce((n) => n + 1)}
            title="Load the model list again"
            aria-label="Load the model list again"
          >
            <Icon name="refresh" size={15} />
          </button>
        </div>
        {props.needsKey ? (
          <span className={styles.note}>Enter the API key to choose from the provider's models.</span>
        ) : error ? (
          <span className={cx(styles.note, styles.bad)}>Couldn't load the model list, so type the model's name. {error}</span>
        ) : models && !models.length ? (
          <span className={styles.note}>The server lists no models; type the model's name.</span>
        ) : models && custom ? (
          <span className={styles.note}>
            {value && !listed ? "Not in the server's list of models; check the name. " : ""}
            <button className={ui.link} onClick={() => { setTyping(false); if (!listed) props.onChange(""); }}>Choose from the {models.length} listed models</button>
          </span>
        ) : null}
      </dd>
    </>
  );
}

function TestRow(props: { target: Target; input: AiSettingsInput; disabled: boolean }) {
  const [result, setResult] = useState<ConnectionTest | null>(null);
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(props.input[props.target]);
  // A result is only about the settings it was run with.
  useEffect(() => setResult(null), [key]);
  const run = async () => {
    setBusy(true);
    try {
      setResult(await api.testConnection(props.target, props.input));
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message, ms: 0 });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <dt />
      <dd className={styles.testRow}>
        <button className={ui.compact} disabled={props.disabled || busy} onClick={() => void run()}>{busy ? "Testing…" : "Test"}</button>
        {result && (
          <span className={cx(styles.note, !result.ok && styles.bad)}>
            {result.ok ? "Works: " : "Failed: "}
            {result.message}
            {result.ok && result.ms > 0 && ` (${(result.ms / 1000).toFixed(1)} s)`}
          </span>
        )}
        {!result && !busy && <span className={styles.note}>Tries these settings before you save them.</span>}
      </dd>
    </>
  );
}
