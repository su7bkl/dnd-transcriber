import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";

// Use ffmpeg to probe the file's duration in seconds.
export function probeDuration(filePath) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", ["-hide_banner", "-i", filePath]);
    let stderr = "";
    ff.stderr.on("data", (b) => (stderr += b.toString()));
    ff.on("error", reject);
    ff.on("close", () => {
      const m = stderr.match(/Duration:\s+(\d+):(\d+):(\d+\.\d+)/);
      if (!m) return reject(new Error(`ffprobe failed: could not parse duration\n${stderr}`));
      const [, h, mn, s] = m;
      resolve(Number(h) * 3600 + Number(mn) * 60 + Number(s));
    });
  });
}

// Split an audio file into `chunkSeconds`-long segments using ffmpeg's segment muxer.
// We re-encode to mp3 (mono, 16 kHz) to keep uploads small — speech doesn't need more,
// and Gemini accepts mp3 input. Returns absolute paths of chunks in order.
export async function splitIntoChunks({ inputPath, outDir, chunkSeconds }) {
  await fs.mkdir(outDir, { recursive: true });
  const pattern = path.join(outDir, "chunk-%05d.mp3");

  await runFfmpeg([
    "-hide_banner",
    "-loglevel", "error",
    "-y",
    "-i", inputPath,
    "-ac", "1",            // mono
    "-ar", "16000",        // 16 kHz — sufficient for speech
    "-b:a", "32k",         // 32 kbps is plenty for speech
    "-f", "segment",
    "-segment_time", String(chunkSeconds),
    "-reset_timestamps", "1",
    pattern,
  ]);

  const files = (await fs.readdir(outDir))
    .filter((f) => f.startsWith("chunk-") && f.endsWith(".mp3"))
    .sort()
    .map((f) => path.join(outDir, f));
  return files;
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const ff = spawn("ffmpeg", args, { stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    ff.stderr.on("data", (b) => (stderr += b.toString()));
    ff.on("error", (e) => reject(new Error(`ffmpeg failed to start: ${e.message}`)));
    ff.on("close", (code) => {
      if (code === 0) return resolve();
      reject(new Error(`ffmpeg exited with code ${code}\n${stderr}`));
    });
  });
}
