# Video Translator

A planned free, local-first CLI for short English clips (initially about five
minutes or less). The goal is to transcribe speech locally, translate it into
natural Bulgarian locally, and produce a shareable MP4 with Bulgarian subtitles
burned into the image plus a UTF-8 `.bg.srt` companion. The original video
must remain unchanged, including its aspect ratio.

## Status

Phase 0 only: TypeScript tooling, a help-only CLI, and baseline tests. Media
inspection, audio extraction, transcription, translation, subtitles, and
rendering are **not implemented**. Supplying a video to the CLI is not supported.
Phase 1 was deferred to keep this first change focused on the foundation.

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

`npm run format` applies Prettier formatting. The lightweight toolchain uses
TypeScript strict mode with NodeNext/ESM, ESLint, Prettier, tsx and Node's
built-in test runner. There are no production dependencies yet.

## Privacy and design

Processing is intended to remain local after dependencies and models are
downloaded: no paid APIs, cloud inference, uploads, telemetry, or cloud fallback.
Users supply their own local videos; social-media downloading is out of scope.
Keep media, generated files, private transcripts, models, secrets and caches
out of Git. `.gitignore` is a safeguard, not a guarantee: review `git status`
before every commit and keep private material in ignored directories.

FFmpeg/FFprobe are planned for media handling. Transformers.js with a quantised,
CPU-capable local Whisper model is the initial transcription candidate. Ollama's
local HTTP API with Qwen3 4B is the initial translation candidate; its exact tag,
licence, hardware fit and Bulgarian quality must be verified later. Transcription
and translation will use replaceable provider interfaces. The target hardware is
an Intel i5-8600K, GTX 1070 (8 GB VRAM), and 16 GB RAM; GPU use is not assumed.
No AI models are downloaded or Ollama installed by this scaffold.

## Roadmap

0. Repository foundation and TypeScript tooling (this change).
1. FFmpeg detection, media inspection, and audio extraction.
2. Local Transformers.js/Whisper English transcription and benchmarking.
3. Ollama setup and local English-to-Bulgarian translation.
4. Subtitle segmentation, SRT generation, and validation.
5. Burn subtitles into a shareable MP4.
6. End-to-end CLI.
7. Translation quality, correction, caching, and performance.

Longer videos, additional languages, MKV subtitle tracks, GPU optimisation and
a GUI are later possibilities, not MVP features.
