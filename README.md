# DnD session transcriber

Web app that takes an audio file of a Dungeons & Dragons session (in Russian), splits it into
chunks with `ffmpeg`, and feeds each chunk to Google Gemini for transcription. The transcript
of every prior chunk is included in the prompt for the next chunk, so that proper nouns,
NPC names, spell names, locations and overall narrative voice stay consistent.

## Requirements

- Node.js 18+
- `ffmpeg` available on `PATH` (https://ffmpeg.org/download.html)
- A Google Gemini API key with access to the audio-capable model (default: `gemini-2.5-flash`)

## Setup

```bash
npm install
cp .env.example .env
# put your real GEMINI_API_KEY in .env
```

## Run

```bash
npm start
# open http://localhost:3000
```

Drag-and-drop a recording (`.mp3`, `.wav`, `.m4a`, `.ogg`, `.flac`, …) onto the page. The server
will return a job id; the client streams progress via Server-Sent Events and finally prints the
full transcript. There is also a `POST /transcribe-sync` endpoint that returns the whole
transcript in one go (simpler to script against).

## Configuration

| Variable            | Default            | Notes                                                          |
| ------------------- | ------------------ | -------------------------------------------------------------- |
| `PORT`              | `3000`             | HTTP port                                                      |
| `GEMINI_API_KEY`    | —                  | required                                                       |
| `GEMINI_MODEL`      | `gemini-2.5-flash` | any Gemini model that accepts audio input                      |
| `CHUNK_SECONDS`     | `120`              | chunk length, 60–180s is reasonable                            |
| `MAX_UPLOAD_MB`     | `500`              | multer upload limit                                            |

## DnD glossary

Edit `glossary.js` to inject your campaign's NPC/location/rule names. The glossary is added
to every chunk's prompt so the model keeps consistent spellings across the whole session.
