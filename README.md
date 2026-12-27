# Video Translator

A planned free, local-first CLI for short English clips (initially about five
minutes or less). The goal is to transcribe speech locally, translate it into
natural Bulgarian locally, and produce a shareable MP4 with Bulgarian subtitles
burned into the image plus a UTF-8 `.bg.srt` companion. The original video
must remain unchanged, including its aspect ratio.

## Status

Phase 2 is in progress: the media adapter inspects video and extracts temporary
audio, and an experimental CPU Whisper provider transcribes English locally.
A separate benchmark command reports timestamps, performance and optional
word-error rate. The main CLI remains help-only; translation, subtitles and
rendering are **not implemented**.

The adapter exposes `detectTools`, `inspectMedia`, and `withExtractedAudio`
through `createMediaAdapter` in [src/media/media.ts](src/media/media.ts).
Inspection returns typed duration, video properties, and audio streams.
Extraction validates the selected stream and creates a 16 kHz, mono, 16-bit
PCM WAV in a uniquely created temporary directory. The supplied async callback
can use the WAV only until it returns; cleanup also runs on errors and cancellation.
Cleanup errors are reported, including alongside any original error. An
optional `AbortSignal` can cancel subprocesses and is passed to the callback,
which is responsible for respecting it during its own work.

## Prerequisites and commands

The target Windows 11 machine already has Node.js LTS, FFmpeg/FFprobe, VS Code,
and Git for Windows installed. Use Node.js 24 LTS or newer. See [SETUP.md](SETUP.md)
for verification and setup; Ollama is only needed in the later translation phase.

```powershell
npm ci
npm run dev -- --help
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
node dist/index.js --help
```

`npm run format` applies Prettier formatting. The project uses TypeScript strict
mode with NodeNext/ESM, ESLint, Prettier, tsx and Node's built-in test runner.

## Local transcription benchmark

Follow [SETUP.md](SETUP.md) to download the quantised
[`Xenova/whisper-tiny.en`](https://huggingface.co/Xenova/whisper-tiny.en)
model (Apache-2.0) once and run the benchmark on your own short English clip.
Inference uses CPU only and refuses remote model loading. It prints a transcript,
segment timestamps, elapsed times, real-time factor, process peak memory, and
optionally word-error rate against a supplied reference. Treat terminal output
and references as private. This is a baseline model, not a quality guarantee:
inspect text and timestamps, especially around overlapping chunks.

## Privacy and design

Processing is intended to remain local after dependencies and models are
downloaded: no paid APIs, cloud inference, uploads, telemetry, or cloud fallback.
Users supply their own local videos; social-media downloading is out of scope.
Keep media, generated files, private transcripts, models, secrets and caches
out of Git. `.gitignore` is a safeguard, not a guarantee: review `git status`
before every commit and keep private material in ignored directories.

FFmpeg/FFprobe are used for media handling. Transformers.js with a quantised,
CPU-capable local Whisper model is the initial transcription candidate. Ollama's
local HTTP API with Qwen3 4B is the initial translation candidate; its exact tag,
licence, hardware fit and Bulgarian quality must be verified later. Transcription
and translation will use replaceable provider interfaces. The target hardware is
an Intel i5-8600K, GTX 1070 (8 GB VRAM), and 16 GB RAM; GPU use is not assumed.
Model download is an explicit separate command; Ollama is not installed.

## Roadmap

0. Repository foundation and TypeScript tooling (complete).
1. FFmpeg detection, media inspection, and audio extraction (implemented).
2. Local Transformers.js/Whisper English transcription and benchmarking (in progress).
3. Ollama setup and local English-to-Bulgarian translation.
4. Subtitle segmentation, SRT generation, and validation.
5. Burn subtitles into a shareable MP4.
6. End-to-end CLI.
7. Translation quality, correction, caching, and performance.

Longer videos, additional languages, MKV subtitle tracks, GPU optimisation and
a GUI are later possibilities, not MVP features.
