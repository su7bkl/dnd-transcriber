import { GoogleGenAI } from "@google/genai";
import fs from "node:fs/promises";
import path from "node:path";
import { buildPromptParts } from "./prompt.js";

const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

let _client = null;
function client() {
  if (_client) return _client;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  _client = new GoogleGenAI({ apiKey });
  return _client;
}

// Transcribe every chunk sequentially. For each chunk we send:
//   - the system instruction (DnD-specific)
//   - the previous chunks' transcripts as prior context
//   - the current audio chunk
// onChunk is invoked as each chunk finishes so the caller can stream progress.
export async function transcribeChunks({ chunks, onChunk, signal }) {
  const prior = []; // { index, start, end, text }
  const results = new Array(chunks.length);

  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw new Error("aborted");

    const { start, end, path: chunkPath } = chunks[i];
    const audioBytes = await fs.readFile(chunkPath);
    const inlineData = {
      mimeType: "audio/mp3",
      data: audioBytes.toString("base64"),
    };

    const { systemInstruction, userText } = buildPromptParts({
      index: i,
      total: chunks.length,
      chunkStart: start,
      chunkEnd: end,
      priorTranscripts: prior,
    });

    const response = await client().models.generateContent({
      model: MODEL,
      config: { systemInstruction },
      contents: [
        {
          role: "user",
          parts: [{ text: userText }, { inlineData }],
        },
      ],
    });

    const text = (response.text || "").trim();
    const record = { index: i, start, end, text };
    results[i] = record;
    prior.push(record);

    if (onChunk) onChunk(record);
  }

  return results;
}

export function deriveChunkTimings(duration, chunkSeconds) {
  const chunks = [];
  let cursor = 0;
  let i = 0;
  while (cursor < duration) {
    const start = cursor;
    const end = Math.min(duration, cursor + chunkSeconds);
    chunks.push({ index: i, start, end, duration: end - start });
    cursor = end;
    i++;
  }
  return chunks;
}

export function basename(p) {
  return path.basename(p);
}
