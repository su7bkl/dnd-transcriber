// DnD Audio Transcriber — клиентский скрипт.
// Бросаем файл → POST /api/transcribe (multipart) → стрим прогресса через SSE.

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("file-input");
const statusEl = document.getElementById("status");
const statusFile = document.getElementById("status-file");
const statusSub = document.getElementById("status-sub");
const statusMeta = document.getElementById("status-meta");
const progressBar = document.getElementById("progress-bar");
const cancelBtn = document.getElementById("cancel-btn");
const resultEl = document.getElementById("result");
const resultText = document.getElementById("result-text");
const copyBtn = document.getElementById("copy-btn");
const downloadBtn = document.getElementById("download-btn");
const resetBtn = document.getElementById("reset-btn");
const chunksEl = document.getElementById("chunks");
const chunksList = document.getElementById("chunks-list");
const chunkSecondsEl = document.getElementById("chunk-seconds");

let currentJobId = null;
let currentFileName = null;
let totalChunks = 0;

// Health-check для отображения длины чанка в футере
fetch("/api/health")
  .then((r) => r.json())
  .then((d) => (chunkSecondsEl.textContent = d.chunkSeconds))
  .catch(() => {});

// ---------------------------------------------------------------------------
// Drag & drop
// ---------------------------------------------------------------------------

["dragenter", "dragover"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.add("drag-over");
  }),
);
["dragleave", "drop"].forEach((ev) =>
  dropzone.addEventListener(ev, (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag-over");
  }),
);
dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) startUpload(file);
});
dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fileInput.click();
  }
});
fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) startUpload(file);
});

cancelBtn.addEventListener("click", async () => {
  if (!currentJobId) return;
  cancelBtn.disabled = true;
  try {
    await fetch(`/api/jobs/${currentJobId}/cancel`, { method: "POST" });
  } catch {}
});

resetBtn.addEventListener("click", resetUI);
copyBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(resultText.textContent);
    copyBtn.textContent = "Скопировано ✓";
    setTimeout(() => (copyBtn.textContent = "Копировать"), 1500);
  } catch {
    copyBtn.textContent = "Не удалось";
    setTimeout(() => (copyBtn.textContent = "Копировать"), 1500);
  }
});
downloadBtn.addEventListener("click", () => {
  const blob = new Blob([resultText.textContent], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = (currentFileName || "transcript").replace(/\.[^.]+$/, "") + ".txt";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

function resetUI() {
  currentJobId = null;
  currentFileName = null;
  totalChunks = 0;
  fileInput.value = "";
  statusEl.hidden = true;
  resultEl.hidden = true;
  chunksEl.hidden = true;
  progressBar.style.width = "0%";
  statusMeta.textContent = "";
  statusSub.textContent = "Подготовка…";
  resultText.textContent = "";
  chunksList.innerHTML = "";
  cancelBtn.disabled = false;
}

function showError(message) {
  statusMeta.innerHTML = "";
  const div = document.createElement("div");
  div.className = "error";
  div.textContent = message;
  statusMeta.appendChild(div);
  cancelBtn.disabled = true;
}

// ---------------------------------------------------------------------------
// Upload + SSE
// ---------------------------------------------------------------------------

async function startUpload(file) {
  resetUI();
  currentFileName = file.name;
  statusEl.hidden = false;
  statusFile.textContent = file.name;
  statusSub.textContent = `Загрузка (${formatBytes(file.size)})…`;
  progressBar.style.width = "5%";

  const form = new FormData();
  form.append("audio", file);

  let res;
  try {
    res = await fetch("/api/transcribe", { method: "POST", body: form });
  } catch (e) {
    statusSub.textContent = "Ошибка сети";
    showError(String(e));
    return;
  }
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      msg = j.error || msg;
    } catch {}
    statusSub.textContent = "Ошибка загрузки";
    showError(msg);
    return;
  }
  const { jobId } = await res.json();
  currentJobId = jobId;
  subscribeToJob(jobId);
}

function subscribeToJob(jobId) {
  const es = new EventSource(`/api/jobs/${jobId}/events`);

  es.addEventListener("snapshot", (e) => onUpdate(JSON.parse(e.data)));
  es.addEventListener("update", (e) => onUpdate(JSON.parse(e.data)));
  es.addEventListener("chunk", (e) => onChunk(JSON.parse(e.data)));
  es.addEventListener("done", (e) => {
    onUpdate(JSON.parse(e.data));
    es.close();
  });
  es.addEventListener("failed", (e) => {
    const j = JSON.parse(e.data);
    statusSub.textContent = "Ошибка";
    showError(j.error || "неизвестная ошибка");
    es.close();
  });
  es.addEventListener("cancelled", (e) => {
    statusSub.textContent = "Отменено";
    es.close();
  });
  es.onerror = () => {
    // EventSource сам переподключается, но в нашем случае job уже конечен,
    // либо упал SSE-стрим. Закрываем и показываем ошибку, если job ещё идёт.
    if (statusEl.hidden) return;
    const stillRunning =
      statusSub.textContent !== "Готово" &&
      statusSub.textContent !== "Ошибка" &&
      statusSub.textContent !== "Отменено";
    if (stillRunning) {
      es.close();
      showError("Потеряно соединение с сервером. Проверьте, что процесс не был остановлен.");
    }
  };
}

function onUpdate(j) {
  if (j.totalChunks) totalChunks = j.totalChunks;
  const file = j.file?.originalName || currentFileName || "";
  statusFile.textContent = file;

  const dur = j.duration ? ` · ${formatTime(j.duration)}` : "";
  switch (j.status) {
    case "queued":
      statusSub.textContent = "В очереди…";
      progressBar.style.width = "8%";
      break;
    case "probing":
      statusSub.textContent = "Определяю длительность…";
      progressBar.style.width = "12%";
      break;
    case "chunking":
      statusSub.textContent = "Нарезаю аудио на чанки…";
      progressBar.style.width = "18%";
      break;
    case "transcribing":
      statusSub.textContent = `Расшифровка… (${j.chunksDone}/${j.totalChunks})${dur}`;
      if (j.totalChunks) {
        const pct = 20 + (j.chunksDone / j.totalChunks) * 78;
        progressBar.style.width = pct.toFixed(1) + "%";
      }
      break;
    case "done":
      statusSub.textContent = "Готово";
      progressBar.style.width = "100%";
      cancelBtn.disabled = true;
      resultEl.hidden = false;
      resultText.textContent = j.result?.fullText || "";
      chunksEl.hidden = false;
      break;
    case "cancelled":
      statusSub.textContent = "Отменено";
      cancelBtn.disabled = true;
      break;
    case "error":
      statusSub.textContent = "Ошибка";
      cancelBtn.disabled = true;
      showError(j.error || "неизвестная ошибка");
      break;
  }
  const chunksDone = j.chunksDone ?? 0;
  const total = j.totalChunks ?? 0;
  statusMeta.textContent =
    total > 0 ? `Фрагментов готово: ${chunksDone} из ${total}${dur}` : "";
}

function onChunk(c) {
  const li = document.createElement("li");
  const t = document.createElement("div");
  t.className = "chunk-time";
  t.textContent = `${formatTime(c.start)} – ${formatTime(c.end)} · фрагмент ${c.index + 1}`;
  const text = document.createElement("div");
  text.className = "chunk-text";
  text.textContent = c.text;
  li.appendChild(t);
  li.appendChild(text);
  chunksList.appendChild(li);
}

function formatBytes(n) {
  if (n < 1024) return n + " Б";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " КБ";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " МБ";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " ГБ";
}

function formatTime(s) {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}
