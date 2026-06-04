import "dotenv/config";
import express from "express";
import multer from "multer";
import path from "node:path";
import fs from "node:fs/promises";
import { v4 as uuid } from "uuid";
import { fileURLToPath } from "node:url";

import { splitIntoChunks, probeDuration } from "./chunker.js";
import {
  transcribeChunks,
  deriveChunkTimings,
  basename as chunkBasename,
} from "./transcriber.js";
import { jobs } from "./jobs.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = __dirname;
const UPLOADS = path.join(ROOT, "uploads");
const PUBLIC = path.join(ROOT, "public");

await fs.mkdir(UPLOADS, { recursive: true });

const PORT = Number(process.env.PORT) || 3000;
const CHUNK_SECONDS = Math.max(30, Number(process.env.CHUNK_SECONDS) || 120);
const MAX_UPLOAD_MB = Number(process.env.MAX_UPLOAD_MB) || 500;

const upload = multer({
  dest: path.join(UPLOADS, "incoming"),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
});

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use(express.static(PUBLIC));

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, chunkSeconds: CHUNK_SECONDS, model: process.env.GEMINI_MODEL || "gemini-2.5-flash" });
});

app.post("/api/transcribe", upload.single("audio"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no file uploaded (field name: audio)" });
  const id = uuid();
  const controller = new AbortController();
  const job = jobs.create({
    id,
    status: "queued",
    file: { originalName: req.file.originalname, size: req.file.size },
    chunks: [],
    result: null,
    error: null,
    startedAt: Date.now(),
    finishedAt: null,
    controller,
  });
  res.json({ jobId: id });

  runJob(id, req.file.path, controller.signal).catch((e) => {
    console.error("job failed", id, e);
    jobs.fail(id, e);
  });
});

// Stream job progress via Server-Sent Events
app.get("/api/jobs/:id/events", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).end();

  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();

  const send = (event, data) => {
    res.write(`event: ${event}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  // Send the current state immediately
  send("snapshot", summarize(job));

  const onUpdate = (j) => j.id === job.id && send("update", summarize(j));
  const onChunk = ({ jobId, chunk }) => jobId === job.id && send("chunk", chunk);
  const onDone = (j) => {
    if (j.id !== job.id) return;
    send("done", summarize(j));
    cleanup();
  };
  const onFailed = (j) => {
    if (j.id !== job.id) return;
    send("failed", summarize(j));
    cleanup();
  };
  const onCancelled = (j) => {
    if (j.id !== job.id) return;
    send("cancelled", summarize(j));
    cleanup();
  };

  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);

  function cleanup() {
    clearInterval(heartbeat);
    jobs.off("updated", onUpdate);
    jobs.off("chunk", onChunk);
    jobs.off("done", onDone);
    jobs.off("failed", onFailed);
    jobs.off("cancelled", onCancelled);
    res.end();
  }

  jobs.on("updated", onUpdate);
  jobs.on("chunk", onChunk);
  jobs.on("done", onDone);
  jobs.on("failed", onFailed);
  jobs.on("cancelled", onCancelled);

  req.on("close", cleanup);
});

app.get("/api/jobs/:id", (req, res) => {
  const job = jobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: "not found" });
  res.json(summarize(job));
});

app.post("/api/jobs/:id/cancel", (req, res) => {
  const job = jobs.cancel(req.params.id);
  if (!job) return res.status(404).json({ error: "not found" });
  res.json(summarize(job));
});

app.post("/api/transcribe-sync", upload.single("audio"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "no file uploaded (field name: audio)" });
  const controller = new AbortController();
  try {
    const result = await runJobInline(req.file.path, controller.signal);
    res.json(result);
  } catch (e) {
    res.status(500).json({ error: String(e?.message || e) });
  } finally {
    safeUnlink(req.file.path);
  }
});

// ---------------------------------------------------------------------------
// Job execution
// ---------------------------------------------------------------------------

async function runJob(jobId, inputPath, signal) {
  const jobDir = path.join(UPLOADS, jobId);
  await fs.mkdir(jobDir, { recursive: true });
  const stagedPath = path.join(jobDir, chunkBasename(inputPath));
  try {
    await fs.copyFile(inputPath, stagedPath);
  } finally {
    await safeUnlink(inputPath);
  }

  jobs.update(jobId, { status: "probing" });
  const duration = await probeDuration(stagedPath);

  jobs.update(jobId, { status: "chunking", duration });
  const chunkPaths = await splitIntoChunks({
    inputPath: stagedPath,
    outDir: path.join(jobDir, "chunks"),
    chunkSeconds: CHUNK_SECONDS,
  });
  const timings = deriveChunkTimings(duration, CHUNK_SECONDS);
  const chunks = chunkPaths.map((p, i) => ({
    path: p,
    start: timings[i]?.start ?? i * CHUNK_SECONDS,
    end: timings[i]?.end ?? (i + 1) * CHUNK_SECONDS,
  }));

  jobs.update(jobId, { status: "transcribing", totalChunks: chunks.length, duration });

  const results = await transcribeChunks({
    chunks,
    signal,
    onChunk: (rec) => {
      jobs.appendChunk(jobId, { index: rec.index, start: rec.start, end: rec.end, text: rec.text });
    },
  });

  const fullText = results.map((r) => r.text).filter(Boolean).join("\n\n");
  jobs.finish(jobId, { chunks: results, fullText });

  // Best-effort cleanup of chunk files; keep the job dir briefly.
  Promise.allSettled(chunks.map((c) => safeUnlink(c.path))).catch(() => {});
}

async function runJobInline(inputPath, signal) {
  const jobDir = path.join(UPLOADS, "sync-" + uuid());
  await fs.mkdir(jobDir, { recursive: true });
  const duration = await probeDuration(inputPath);
  const chunkPaths = await splitIntoChunks({
    inputPath,
    outDir: path.join(jobDir, "chunks"),
    chunkSeconds: CHUNK_SECONDS,
  });
  const timings = deriveChunkTimings(duration, CHUNK_SECONDS);
  const chunks = chunkPaths.map((p, i) => ({
    path: p,
    start: timings[i]?.start ?? i * CHUNK_SECONDS,
    end: timings[i]?.end ?? (i + 1) * CHUNK_SECONDS,
  }));
  const results = await transcribeChunks({ chunks, signal });
  const fullText = results.map((r) => r.text).filter(Boolean).join("\n\n");
  return { duration, chunkSeconds: CHUNK_SECONDS, chunks: results, fullText };
}

function summarize(job) {
  return {
    id: job.id,
    status: job.status,
    file: job.file,
    duration: job.duration,
    totalChunks: job.totalChunks,
    chunksDone: job.chunks.length,
    chunks: job.chunks,
    result: job.result,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

async function safeUnlink(p) {
  try {
    await fs.unlink(p);
  } catch {}
}

app.listen(PORT, () => {
  console.log(`DnD transcriber listening on http://localhost:${PORT}`);
  console.log(`chunk=${CHUNK_SECONDS}s, model=${process.env.GEMINI_MODEL || "gemini-2.5-flash"}`);
});
