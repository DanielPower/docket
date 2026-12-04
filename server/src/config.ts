import path from "node:path";

function env(name: string, fallback?: string): string {
  const v = process.env[name];
  if (v !== undefined && v !== "") return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`Missing required environment variable ${name}`);
}

const dataDir = path.resolve(env("DATA_DIR", "./data"));

export const config = {
  databaseUrl: env("DATABASE_URL"),
  port: Number(env("PORT", "8080")),
  host: env("HOST", "0.0.0.0"),
  dataDir,
  /** Files dropped here are ingested and then removed. Empty string disables it. */
  consumeDir: env("CONSUME_DIR", path.join(dataDir, "consume")),
  /** Run the processing worker inside the web server process. */
  runWorker: env("RUN_WORKER", "true") === "true",
  workerConcurrency: Number(env("WORKER_CONCURRENCY", "2")),
  /**
   * Built-in FTP server for scanners (scan to FTP). On when FTP_USER and
   * FTP_PASSWORD are set. Port 2121 because the container doesn't run as root;
   * publish it as 21 if the scanner can't use another port.
   */
  ftp: {
    user: env("FTP_USER", ""),
    password: env("FTP_PASSWORD", ""),
    port: Number(env("FTP_PORT", "2121")),
    /** The address scanners reach Docket at (the Docker host's LAN IP); needed for PASV behind Docker's port mapping. */
    pasvAddress: env("FTP_PASV_ADDRESS", "") || undefined,
    /** Passive data ports, "first-last"; publish the same range. */
    pasvPorts: env("FTP_PASV_PORTS", "30000-30009").split("-").map(Number) as [number, number],
  },
  ocr: {
    /** Tesseract language codes joined with "+", e.g. "eng+fra". */
    languages: env("OCR_LANGUAGES", "eng"),
    ocrmypdfBin: env("OCRMYPDF_BIN", "ocrmypdf"),
  },
  // Which providers and models to use is set up in the app (Settings), not here.
  ai: {
    /** OCR text beyond this many characters is cut, and the model is told so. */
    maxContentChars: Number(env("AI_MAX_CONTENT_CHARS", "60000")),
    /** never | auto | always: also send the PDF itself so the model can see layout. */
    attachPdf: env("AI_ATTACH_PDF", "auto") as "never" | "auto" | "always",
    /** Documents larger than this are never sent as PDF (bytes). */
    attachPdfMaxBytes: Number(env("AI_ATTACH_PDF_MAX_BYTES", String(15 * 1024 * 1024))),
    /** How many already-filed similar documents to show the model as examples. */
    exampleCount: Number(env("AI_EXAMPLE_COUNT", "3")),
    /** Most tool calls the Ask assistant may make for one question. */
    askMaxSteps: Number(env("AI_ASK_MAX_STEPS", "8")),
  },
  embeddings: {
    chunkChars: Number(env("EMBEDDING_CHUNK_CHARS", "1500")),
    /**
     * Which documents count as a match by meaning. Similarity scales differ
     * between models, so the main cut is relative: keep documents within
     * SEMANTIC_MARGIN of the best match, and never below SEMANTIC_MIN_SIMILARITY.
     */
    minSimilarity: Number(env("SEMANTIC_MIN_SIMILARITY", "0.15")),
    margin: Number(env("SEMANTIC_MARGIN", "0.05")),
  },

};
