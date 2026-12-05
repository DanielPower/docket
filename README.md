# Docket

A self-hosted document archive that uses an **entity-component** model instead of fixed document types.

- **Components** are reusable groups of typed fields (`Invoice`: vendor, total, due date…). Attach any combination to a document. A component with no fields works as a tag.
- **Objects** are things that exist independently of any document: a car, a house, a person, an account. They carry components too (`Vehicle`: make, model, VIN…).
- Documents **link** to objects through `ref` fields, so the car's details live once on the car instead of being copied onto every bill.

A car repair bill is `Invoice` + `Related asset → 2019 Civic` + `Vehicle service`. A plumbing bill is `Invoice` + `Related asset → 88 Maple Crescent`. Neither duplicates any field definitions.

## How ingestion works

1. **Upload** through the web UI (drag files anywhere), send scans to Docket's built-in FTP server, or drop files into the consume folder.

   **Scan to FTP** is the fastest and safest way to get scans in: Docket knows a scan is complete when the scanner closes the transfer, and the scanner only hears "done" once the document is in the inbox, so a failure shows on the scanner. Set `FTP_USER` and `FTP_PASSWORD`, publish the FTP port and the passive port range, set `FTP_PASV_ADDRESS` to the Docker host's LAN IP, and point the scanner's FTP profile at it (passive mode, any folder). Nothing is stored as files: folders are accepted but ignored, and listings are empty. There's no TLS, so keep it on the home network.

   **The consume folder** is scanned every second. A file is taken once its size stops changing and, for PDF, JPEG and PNG, once its end marker has been written, so a scanner that pauses mid-file isn't ingested half-written. On a network share mounted with NFS, add `actimeo=1` to the mount options so new files aren't hidden by NFS caching.

   The inbox updates live: new documents and status changes are pushed to the browser as they happen.
2. **OCR**: [OCRmyPDF](https://ocrmypdf.readthedocs.io/) + Tesseract add a text layer to scanned pages (pages that already have text are left as they are) and produce a searchable PDF. Text is indexed in Postgres full-text search.
3. **AI proposal**: the language model reads the text (and the PDF itself for short documents), the component catalog, your existing objects, and a few similar documents you've already filed. It proposes:
   - a title and date
   - components with field values, including links to existing objects
   - **new component definitions** when nothing existing fits a reusable concept
   - **new objects** when the document concerns something not yet tracked (e.g. a car seen for the first time)
4. **Inbox**: you review the proposal next to the document preview, edit anything, and file it. New components and objects are created in the same transaction. If AI isn't configured or fails, documents still land in the inbox for manual filing.

   To change the proposal without editing it by hand, describe the change ("use an amount and a billing frequency instead of an annual amount") and choose **Revise**. The AI gets the proposal as you've edited it, plus your earlier requests for this document, and changes only what you asked about. When you edit a proposed component's fields by hand, values already filled in follow renamed fields and are converted when a field's type changes.

   **Duplicate objects.** Fields can be marked as identifiers (VIN, licence plate, account or policy number; the "ID" checkbox in the component editor). A proposed new object that shares a component and an identifier value with an existing object is that object: the document links to the existing one, and details it doesn't have yet (say, a plate) are listed under "When you file" as changes to that object. Conflicting values are left alone and mentioned. This check runs when the AI proposes, every time you open an inbox document (so documents analysed in the same batch see objects filed since), and again when you file. When a proposed object only looks like one you have (same make and model, say), the review asks "Is this the one you already have?" with the two side by side; for anything else, choose "Already have it?" on the proposed object. To clean up duplicates that already exist, use "Possible duplicates" on the Objects page, or "Merge" on an object's page. Merging moves every link to the kept object and copies over details it lacks; where both have a value, the kept object's wins.

Because filed documents are used as examples, the AI picks up your conventions as you correct it.

**What the review shows you.** The inbox groups documents into *Needs you* (a question to answer: a look-alike object, a new component, a missing required field, a page with no text that may be blank), *Ready*, *Processing* and *Couldn't read*, and each row says what filing it will do. In the review, everything filing does besides filing the document (objects it creates, objects it changes, components it adds) is listed under **When you file**, and the File button names it ("File · creates 1 object"). Values are marked when the AI inferred them rather than reading them (≈), when you changed them (you), or when the last **Revise** changed them (rev); hovering a value highlights where it appears in the document. Only empty optional fields are folded away. While a look-alike question is open, File waits for your answer, so a duplicate object is never created by accident. A component proposed as new that another document has created since (common when a batch is analysed together) is switched to the existing one when you open the document.

**Reviewing quickly.** J and K move through the inbox (Skip is J), and Ctrl/⌘+Enter files the open document. Documents in *Ready* can be ticked and filed together: **File N…** shows each one's effects first, and nothing is filed until you confirm. Edits are kept while you look at other documents. After filing or deleting, the toast offers **Undo**.

**Finding things.** Ctrl/⌘+K (or /) opens a search box from anywhere: it finds documents and objects, and a question goes to Ask. On the Documents page, filters are chips on one line, the table shows totals per year, and clicking a row opens a summary beside it (↑/↓ to move, Enter to open). An object's page shows what it has cost, by year and month, and which document each of its details came from. Components and the trash are under the ⚙ menu.

**Trash.** Deleted documents go to the trash (in the ⚙ menu) and are deleted for good, with their files, after 30 days. Uploading a file that's in the trash restores it.

## Fixing pages

A page that came out sideways, mirrored, crooked or blank can be fixed in the document viewer, on a document's page or in the inbox:

- Hover over a page (tap it on a phone) for **↺ ↻**. One click rotates that page, saves, and reads its text again, with Undo.
- **Edit pages** in the viewer toolbar opens a grid of the pages: rotate, flip left to right or top to bottom, crop and straighten (with **Detect edges** for photos of paper on a desk), remove pages, or drag them into a new order. Every pending change is listed with its own Undo, and nothing is written until **Save**. Keys: `R` / `Shift+R` rotate, `H` / `V` flip, `C` crop, `Delete` remove, `Ctrl+Z` undo.

Saving rebuilds the searchable PDF from the original upload plus the full list of edits, then runs OCR on it again (without `--rotate-pages`, since you chose the rotation), so edits never stack up losses. Born-digital pages keep their vector text; photos are re-rendered from the first searchable PDF. The original upload is never changed, the first searchable PDF is kept as `archive/<id>.base.pdf` while edits exist, and **Revert to original pages** in the ⋯ menu puts it back. The filed title and details aren't touched. Re-analyzing with OCR from the original drops the page edits. API: `PUT /api/documents/:id/pages` and `POST /api/documents/:id/pages/revert`.
## Merging documents

When the sheets of one document have to be scanned separately (an invoice and its debit receipt, which don't go through the feeder together), merge them in the inbox:

- **Merge with…** in the review's ⋯ menu (or `M`) lists the other inbox documents, closest scan time first, with a matching amount marked. Tick the ones that belong to this document.
- The AI suggests merges. When it analyses a document, it also sees the start of the other inbox documents that arrived within 10 minutes, and names any that are pieces of the same document (a debit receipt for an invoice, a page fed separately, an attachment). The review then asks "Part of this document?" with the AI's reason, **Merge…** and **Not related**. Without AI there's no suggestion, but **Merge with…** still lists the nearest scans first.
- Ticking several documents in *Ready* shows **Merge N** next to **File N…**; they merge into the one scanned first.
- **Copies.** The same paper often arrives twice: a receipt photographed at the till and scanned weeks later. The AI also sees documents, filed or in the inbox, that share an amount with this one's text, and says when one is another copy of it. The review then asks "Same document as …?" with both side by side: **Keep this one** / **Keep the other** (the other copy goes to the trash, with Undo), or **Delete this copy** when the other is already filed, and **Not the same**. Until you answer, the document waits in *Needs you* and isn't filed.
- Pages start in scan order. Drag pages, or select one and use the arrows (← →), to reorder; the Order list moves whole documents. **Scan order** puts them back.

Merging keeps the document you started from. Its searchable PDF becomes the chosen pages of every part's searchable PDF, page edits included, so nothing is OCRed again; its text and search are updated and the AI reads it again. The other documents go to the trash marked as merged, and **Undo** (on the toast, or **Split back into N documents** in the ⋯ menu while they're still in the trash) puts every document back as it was. The original uploads are never changed: on the document page, **Original** lists each one, plus a PDF of all the pages as merged, which is what **Edit pages** and **Redo OCR** work from. Only documents that have been read and are in the inbox can be merged. API: `POST /api/documents/:id/merge` with `{ pages: [{ id, page }] }` (every page of each document, once) and `POST /api/documents/:id/unmerge`.

## On your phone

Docket works in a phone's browser: the navigation moves to a bottom tab bar (with + for Scan and Upload), the inbox and document pages stack, and search filters fold behind a **Filters** button. PDFs are drawn with PDF.js, since mobile browsers don't show a PDF inside a page.

- **Scan** opens the rear camera. Take one photo per page, reorder or remove pages, and upload them as one PDF.
- **Install** it from Chrome's menu (*Add to home screen* / *Install app*). This needs HTTPS, which a reverse proxy with a real certificate provides.
- **Share to Docket**: once installed, Docket appears in Android's share sheet. Share a PDF or image from any app, including a document scanner app with edge detection (Google Drive's scanner, for example). Files arrive at `POST /share` and open in the inbox.
- If the phone can't reach the server (e.g. off your home network without a VPN), the installed app shows a "can't reach Docket" page instead of a browser error. Nothing is cached for offline use.

## Running it

You need Postgres 13+ (for `gen_random_uuid()`) and Docker. Every push to `main` publishes an image for amd64 and arm64 to `ghcr.io/danielpower/document` (tags `latest` and `sha-<commit>`), built by `.github/workflows/docker.yml` after typecheck and tests pass. Copy `docker-compose.yml` and `.env.example` to the server; you don't need the rest of the source.

```bash
cp .env.example .env    # set DATABASE_URL
```

AI is set up in the app, not in `.env`: open **Settings** (the sliders icon in the top bar) and choose a provider, its API key and a model. See [AI providers](#ai-providers).

If the package is private, log in to the registry once with a GitHub personal access token (classic) that has the `read:packages` scope:

```bash
docker login ghcr.io -u <github-username>
```

```bash
docker compose pull && docker compose up -d
```

To update, run the same command again. To pin a version, change `latest` in `docker-compose.yml` to a `sha-…` tag.

Open http://localhost:8080. Tables are created on first start (migrations live in `server/src/migrations`).

Create the database and user first if they don't exist yet, for example:

```sql
create user docket with password 'change-me';
create database docket owner docket;
```

**Backups**: your Postgres backups cover all metadata. Also back up the `./data` volume, which holds the original files, the searchable PDFs, and thumbnails.

**Authentication**: there is none built in. Put Docket behind your reverse proxy's auth (Authelia, Authentik, oauth2-proxy, Tailscale…) and don't expose it directly.

**File ownership**: the container starts as root only long enough to give `./data` and `./consume` to UID/GID 1000, then runs as that user. Set `PUID`/`PGID` in `.env` to use a different owner.

**OCR languages**: the published image includes English only. For other languages, build the image yourself (`build: .` in `docker-compose.yml`) with `--build-arg TESSERACT_LANGS="fra"`, and set `OCR_LANGUAGES=eng+fra`.

### AI providers

Settings has two parts, both optional. Docket works without AI; documents then arrive in the inbox without a proposal.

- **Language model**: reads new documents, answers in Ask, and designs components. Providers:
  - **Anthropic**: an API key and a Claude model.
  - **OpenAI**: an API key and a model.
  - **OpenAI-compatible**: any server with the Chat Completions API, given its base URL up to `/v1` (llama-swap, llama-server, Ollama, vLLM, LiteLLM, OpenRouter…). The key is optional. The server must support structured outputs (`response_format` with a JSON schema) and, for Ask, tool calls; llama-server needs `--jinja` for tools.
- **Search by meaning**: an embedding model behind an OpenAI-compatible embeddings API, or the same server as the language model.

The model is picked from the models the provider lists (or typed, for one it doesn't list), and **Test** tries the settings before you save. Keys are stored in Docket's database and never sent back to the browser; a saved key is only used with the provider and base URL it was saved for. Effort is sent only when set: Anthropic takes `low` to `max`, OpenAI-style APIs `low` to `high` as `reasoning_effort`. **Off** turns reasoning off: `reasoning_effort: "none"` for OpenAI, and `chat_template_kwargs: {"enable_thinking": false}` for OpenAI-compatible servers (Qwen3 and similar on llama.cpp or vLLM). PDFs are attached for Anthropic and OpenAI only.

The settings are read at startup and reloaded when they change, also by a worker running in another process.

### Configuration

| Variable | Default | |
|---|---|---|
| `DATABASE_URL` | required | Postgres connection string |
| `AI_ATTACH_PDF` | `auto` | Also send the PDF (layout, tables). `auto` = documents of up to 5 pages |
| `AI_MAX_CONTENT_CHARS` | `60000` | Longer OCR text is cut, and the model is told so |
| `AI_EXAMPLE_COUNT` | `3` | Similar filed documents shown to the model |
| `OCR_LANGUAGES` | `eng` | Tesseract languages |
| `WORKER_CONCURRENCY` | `2` | Documents processed in parallel |
| `DATA_DIR` / `CONSUME_DIR` | `/data` / `/consume` | Storage and drop folder |
| `FTP_USER` / `FTP_PASSWORD` | — | Turn on the built-in FTP server for scanners |
| `FTP_PORT` | `2121` | FTP control port (the container doesn't run as root, so not 21; publish it as `21:2121` if the scanner needs 21) |
| `FTP_PASV_ADDRESS` | the address the scanner connected to | Address given to scanners for passive transfers. Behind Docker's port mapping, set it to the host's LAN IP |
| `FTP_PASV_PORTS` | `30000-30009` | Passive data ports; publish the same range |
| `PUID` / `PGID` | `1000` | User and group the container runs as |
| `AI_ASK_MAX_STEPS` | `8` | Most searches/reads the Ask assistant makes for one question |
| `EMBEDDING_CHUNK_CHARS` | `1500` | Size of the text chunks that get embedded |
| `SEMANTIC_MARGIN` | `0.05` | Documents within this similarity of the best match count as matches by meaning |
| `SEMANTIC_MIN_SIMILARITY` | `0.15` | Nothing below this counts. Raise it if unrelated documents show up as "similar meaning" |

## Searching

The Documents page combines:

- full-text search over title, field values, linked object names, and OCR text (`websearch` syntax: `"exact phrase"`, `-exclude`, `or`)
- **matching by meaning** (when semantic search is set up): "water damage" finds the plumber's leak repair, "car maintenance" finds oil changes. Results that match only by meaning are labelled. Keyword and meaning rankings are blended with reciprocal rank fusion, and a checkbox turns meaning off
- "has component", "linked to object" and date-range filters
- typed field filters, e.g. *Invoice › Total ≥ 500*, *Invoice › Paid is No*, *Insurance policy › End on/before 2026-01-01*

**Ask AI** (the button next to Search) turns a question like "how much do I owe on unpaid house bills this year?" into those filters, plus a total when the question asks for one (sum, average, min, max or count, optionally per year, month or linked object). It shows how it read the question. The filters it sets are ordinary filters you can adjust, and the total follows them. Totals only use exact word matching, never "similar meaning", so they don't silently include loosely related documents.

The Documents page shows cards or a **table** whose columns are fields you pick (or ones chosen from the results). **Export CSV** downloads every matching document with those columns.

The **Ask** page answers questions from the documents' contents ("when does my home insurance renew, and what's the deductible?"). The model searches, totals and reads documents with tools, then answers with numbered links to the documents it used. Citations are checked: only documents the tools actually returned can be cited. Each question costs a few model calls, up to `AI_ASK_MAX_STEPS`.

The same filters are available over the API:

```
GET  /api/documents?q=brakes&component=invoice&where=invoice.total:gte:500&ref=<object id>&from=2025-01-01
POST /api/documents/aggregate?<same query>   {"fn": "sum", "component": "invoice", "field": "total", "groupBy": "year"}
POST /api/ai/interpret                       {"question": "..."}
POST /api/ai/ask                             {"question": "..."}
```

### Semantic search setup

Semantic search needs two things. Without them it stays off and everything else works.

1. **The pgvector extension** in Docket's database. Install the package on the Postgres server (e.g. `postgresql-18-pgvector`), then run once as a superuser, connected to Docket's database:

   ```sql
   CREATE EXTENSION vector;
   ```

   Docket creates its table of document chunks itself, sized to the embedding model.

2. **An embedding model** behind an OpenAI-compatible `/v1/embeddings` API, such as llama-swap/llama-server, Ollama, OpenAI, or another hosted service. Choose it under **Search by meaning** in Settings. The default query prefix suits Qwen3-Embedding served by llama-server with `--embedding --pooling last`.

Documents are embedded in the background after OCR, and existing documents are embedded the first time semantic search turns on. If the embeddings API is unreachable, search falls back to keywords and Docket keeps retrying. Changing the embedding model re-embeds everything; if the new model has different dimensions, the old vectors are dropped first. When semantic search is configured but off, or documents are still waiting to be embedded, a chip in the top bar says so and why, with a **Retry now** button that checks the embeddings API immediately (also `POST /api/semantic/retry`). `GET /api/status` has the same details under `semantic`.

Field values are stored in typed columns (`numeric`, `date`, `boolean`, `uuid` refs), so they're straightforward to query from SQL too. For example, maintenance spending per vehicle per year:

```sql
select car.title, extract(year from d.document_date) as year, sum(total.value_number)
from document d
join component_instance inv on inv.entity_id = d.entity_id
join component_def invd on invd.id = inv.component_id and invd.key = 'invoice'
join field_value total on total.instance_id = inv.id
join field_def tf on tf.id = total.field_id and tf.key = 'total'
join component_instance link on link.entity_id = d.entity_id
join field_value lv on lv.instance_id = link.id and lv.value_ref is not null
join entity car on car.id = lv.value_ref
join component_instance veh on veh.entity_id = car.id
join component_def vd on vd.id = veh.component_id and vd.key = 'vehicle'
group by 1, 2 order by 1, 2;
```

## Development

Requires Node 24 or newer. The server has no build step: Node runs the TypeScript sources directly using [type stripping](https://nodejs.org/api/typescript.html#type-stripping). That means the server code must use erasable TypeScript only (no `enum`, `namespace`, or constructor parameter properties), and relative imports use `.ts` extensions. `tsconfig.json` sets `erasableSyntaxOnly`, so `npm run typecheck` reports violations. `tsc` is only used for type checking.

```bash
npm install
```

```bash
cp .env.example .env    # the server scripts load ./.env when it exists
```

```bash
npm run dev --workspace server
```

```bash
npm run dev --workspace web
```

The Vite dev server proxies `/api` to `localhost:8080`. The local machine needs `ocrmypdf`, `tesseract`, and `poppler-utils` on the PATH (or set `OCRMYPDF_BIN`). Run the unit tests with `npm test`, and typecheck both workspaces with `npm run typecheck`.

`.env` is read in two places: Docker Compose passes it into the container (`env_file` in `docker-compose.yml`), and the server's npm scripts pass it to Node with `--env-file-if-exists`. Variables already set in the environment take precedence over the file.

### Layout

```
server/src/
  migrations/001_init.sql   schema: component_def, field_def, entity, document, component_instance, field_value
  services/entities.ts      loading and applying drafts (the inbox, document, and object editors all use this)
  services/ai.ts            prompts, structured-output schema, validation of the model's output
  services/llm.ts           one interface over Anthropic and OpenAI-style Chat Completions
  services/settings.ts      AI provider settings (stored in the database, reloaded across processes)
  services/ocr.ts           OCRmyPDF / pdftotext / thumbnails
  services/pages.ts         page edits: rebuilds the PDF with pdf-lib, then OCRs it
  services/search.ts        full-text, semantic and field filters; totals
  services/embeddings.ts    embeddings API client, pgvector table, background embedding job
  services/ai-query.ts      Ask AI (question -> filters) and the Ask assistant (tool use)
  worker.ts                 queued -> ocr -> analyzing -> inbox (uses SELECT … FOR UPDATE SKIP LOCKED; no Redis)
  shared/types.ts           types shared with the web UI
  shared/pageTransform.ts   page edit geometry, shared with the page editor
web/src/
  components/DraftEditor.tsx  the metadata editor used in the inbox, on documents, and on objects
  pages/                      Inbox, Documents (search), Ask, Objects, Components
  global.css                  CSS variables and element defaults only (no classes)
  ui.module.css               shared classes: buttons, alerts, badges, lists, page layout
  *.module.css                each component's own styles (CSS Modules)
web/scripts/check-css-modules.mjs  run by `npm run typecheck`: no classes in global.css, no literal
                                   class names, and every styles.x exists in its module
```

### Data model notes

- A **draft** (`shared/types.ts`) is the editable form of an entity's metadata: title, date, components with values, plus component definitions and objects to create. The AI outputs one; the UI edits it; `PUT /api/documents/:id/draft` applies it in one transaction.
- The AI's output is validated before it reaches the inbox. Unknown components and fields, values that don't parse for their type, and links to nonexistent objects are dropped and listed as warnings in the review panel.
- AI-proposed component definitions aren't stored until you file the document. If two inbox documents propose the same key, the second one reuses whichever was created first.
- With Anthropic (at its default URL), each AI request uses `fallbacks: "default"`, so if the model declines a document for policy reasons, the server retries on a fallback model.
