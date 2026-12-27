# Claude project instructions

## Shared project rules

Video Translator is a free, local-first, CLI-first Node.js/TypeScript project.
The eventual goal is to turn short English clips (initially around five minutes
or less) into an MP4 with burned-in Bulgarian subtitles and a UTF-8 `.bg.srt`
file. Never modify the source video or its aspect ratio.

All application code and orchestration must be TypeScript/Node.js. Do not use
Python, paid APIs, hosted inference, cloud processing, media uploads, social
downloads, telemetry, or cloud fallback. Processing stays local after dependencies
and models are downloaded. No GUI, database, accounts, dubbing, voice cloning, or
unnecessary infrastructure in the MVP. Never commit media, generated output,
private transcripts, model weights, secrets, or caches.

The target is Windows 11 with i5-8600K, GTX 1070 (8 GB VRAM), and 16 GB RAM.
Node.js LTS, FFmpeg/FFprobe, VS Code, and Git are already installed. Do not assume
GPU use. Use strict TypeScript, npm, ESM/NodeNext, and FFmpeg/FFprobe. The initial
transcription candidate is quantised CPU-capable Transformers.js/Whisper; the
translation provider uses Ollama's local HTTP API with TranslateGemma 4B by
default and Qwen3 4B as an option, subject to verification of hardware fit and
Bulgarian quality. Keep both behind replaceable provider interfaces. Do not
install Ollama or download models in the foundation phase.

Phases: 0 foundation; 1 FFmpeg detection, inspection and audio extraction;
2 local transcription and benchmarking; 3 Ollama and translation; 4 subtitle
segmentation, SRT and validation; 5 burned-in MP4; 6 end-to-end CLI;
7 quality, correction, caching and performance. Long videos, other languages,
MKV tracks, GPU optimisation and GUI are later possibilities.

Current progress: the Phase 1 media adapter detects FFmpeg/FFprobe, inspects
local video and extracts validated temporary audio. Phase 2 is complete: a
replaceable CPU-only Transformers.js/Whisper provider and a transcription
benchmark are implemented. Phase 3 is complete: a replaceable local Ollama
provider translates English transcript segments to Bulgarian using
`translategemma:4b` by default or `qwen3:4b` optionally, and a separate
benchmark exercises both stages. Phase 4 is complete: a separate command
generates validated UTF-8 Bulgarian SRT with estimated split timings. Phase 5
is complete: a separate command burns an existing SRT into a new MP4, keeping
all audio tracks as AAC. Phase 6 is complete: the main CLI orchestrates
transcription, translation, SRT generation and rendering locally. Phase 7 is
in progress: optional review and opt-in local SRT caching, quality warnings
and processing timings are implemented. Generated cues use at most two lines
of 42 Unicode code points; edited SRTs may have extra or longer lines and
surrounding spaces, with layout warnings rather than errors. Edited cues still
require valid text and sequential, non-overlapping timings within the video.
Translation quality, timing and performance need further review on
representative clips. Model downloads are explicit; inference stays local.
Callbacks must cooperate with cancellation; native Whisper inference cannot be
interrupted mid-call. See README.md and SETUP.md for usage, quality limitations
and smoke testing.

Keep changes focused, validate untrusted data, avoid `any`, separate domain logic
from CLI/process adapters, handle asynchronous failures, minimise dependencies,
and test behavior and error paths. For media processes use `spawn` with
argument arrays and `shell: false`, support Windows paths with spaces and Cyrillic,
handle missing tools, process errors, non-zero exits, cancellation, collisions and
cleanup, and preserve sources. Mock process tests and document real Windows smoke
tests; never claim checks or functionality that have not actually run or exist.

Whenever any of `.github/copilot-instructions.md`, `AGENTS.md`, or `CLAUDE.md`
is created, edited, renamed, or deleted, ensure all three exist and synchronise
shared goals, facts, architecture, technology, phases and mandatory rules in the
same task. Merge deliberately, preserving tool-specific conventions; stop once
semantically consistent without recursive formatting-only edits. Report whether
synchronisation completed.

## Claude-specific guidance

Keep implementation and documentation consistent with the currently completed phase.
