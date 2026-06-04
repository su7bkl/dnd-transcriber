import { properNouns, fantasyTerms, styleNotes } from "./glossary.js";

const styleBlock = styleNotes.map((s) => `- ${s}`).join("\n");
const nounsBlock = properNouns.map((s) => `- ${s}`).join("\n");
const termsBlock = fantasyTerms.map((s) => `- ${s}`).join("\n");

const SYSTEM_INSTRUCTION = `Ты — транскрибатор аудиозаписей настольных ролевых игр (Dungeons & Dragons, D&D, другие TTRPG) на русском языке.

Твоя задача: получить аудиофрагмент и вернуть ТОЛЬКО дословную расшифровку речи на русском языке. Никаких пояснений, заголовков, преамбул, маркеров формата — только текст того, что сказано.

Правила стиля:
${styleBlock}

Словарь имён и терминов, которые нужно сохранять в единой форме:
Имена собственные, локации, организации:
${nounsBlock}

Игровые термины:
${termsBlock}

Если имя или термин из словаря появляется в аудио — пиши его ровно в той форме, в которой он дан. Не переводи, не транслитерируй иначе, не склоняй без необходимости (в русском склонение допустимо, если оно звучит естественно: «в Засаде», «с Эльминстером»).
`;

function buildUserPrompt({ index, total, chunkStart, chunkEnd, priorTranscripts }) {
  const contextBlock =
    priorTranscripts.length === 0
      ? "Контекст: это самый первый фрагмент записи."
      : priorTranscripts
          .map(
            (t) =>
              `--- Фрагмент ${t.index + 1} (${formatTime(t.start)}–${formatTime(t.end)}) ---\n${t.text}`,
          )
          .join("\n\n");

  return `Фрагмент ${index + 1} из ${total}.
Тайм-код фрагмента в исходной записи: ${formatTime(chunkStart)} – ${formatTime(chunkEnd)}.

КОНТЕКСТ ПРЕДЫДУЩИХ ФРАГМЕНТОВ (для сохранения единообразия имён и сюжета):
${contextBlock}

ТЕКУЩИЙ АУДИОФРАГМЕНТ приложен ниже. Верни только его дословную расшифровку.`;
}

function formatTime(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function buildPromptParts({ index, total, chunkStart, chunkEnd, priorTranscripts }) {
  return {
    systemInstruction: SYSTEM_INSTRUCTION,
    userText: buildUserPrompt({ index, total, chunkStart, chunkEnd, priorTranscripts }),
  };
}
