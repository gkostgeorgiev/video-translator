# Video Translator

A planned free, local-first CLI for short English clips (initially about five
minutes or less). The goal is to transcribe speech locally, translate it into
natural Bulgarian locally, and produce a shareable MP4 with Bulgarian subtitles
burned into the image plus a UTF-8 `.bg.srt` companion. The original video
must remain unchanged, including its aspect ratio.

## Status

Phases 2-6 are functionally complete for the current MVP: the CPU Whisper
provider transcribes English locally, an Ollama provider translates timestamped
segments to Bulgarian, and the CLI generates a validated SRT and a new MP4
with burned-in subtitles. Phase 7 is in progress: optional review and caching,
quality warnings and processing timings are available. Translations and
estimated timings still need human review.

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
for verification and setup; Ollama is needed for Phase 3 translation.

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

## Translate a video

For a step-by-step Git Bash walkthrough, see [instructions.md](instructions.md).

After setting up the local Whisper and Ollama models, run:

```powershell
npm run dev -- 'C:\Videos\english sample.mp4'
```

The command transcribes and translates English speech, creates
`english sample.bg.srt`, and burns it into `english sample.subtitled.mp4`,
both beside the source. It reports progress and subtitle warnings. Use
`--output <file.mp4>`, `--subtitles <file.srt>`, or `--model qwen3:4b` to
change the destination or translation model. Existing files are never
overwritten. Both output directories must exist and support hard links.

The SRT is saved before rendering. If rendering fails or is cancelled, the
command reports its path and retains it; use the separate `subtitles:render`
command below to retry without retranscribing. Review the SRT and video:
translation and estimated timings can be wrong. To edit subtitles before
burning them in, use `--review` or the separate generation and rendering commands.
See [SETUP.md](SETUP.md) for a Git Bash smoke test and prerequisites.

### Review and reuse subtitles

Add `--review` to pause after SRT generation. Edit the printed SRT path in
your preferred editor, save as UTF-8, and press Enter to validate and render;
enter `q` to cancel. Invalid SRT edits are reported so you can correct them
and try again. Extra lines, long lines, and surrounding spaces are accepted;
layout and readability suggestions are warnings, not errors. The SRT remains
available if you cancel.

Add `--cache` to opt in to retaining generated SRT text and warnings in
`.cache/video-translator` under the current working directory. Repeated runs
can reuse them without transcription or translation when the video, models and
pipeline inputs match; choose new output paths because existing files are not
overwritten. The cache contains private text in plaintext, has no automatic
expiry, and requires local FFmpeg, Whisper files and Ollama to validate a hit.
An edited SRT does not update the cached original. Delete that cache directory
when no longer needed, and keep it out of Git.

The CLI reports processing times and flags some potentially untranslated
segments and readability issues. These are review aids, not measurements or
guarantees of translation accuracy. Cache fingerprinting also takes time.

## Local transcription benchmark

Follow [SETUP.md](SETUP.md) to download the quantised
[`Xenova/whisper-tiny.en`](https://huggingface.co/Xenova/whisper-tiny.en)
model (Apache-2.0) once and run the benchmark on your own short English clip.
Inference uses CPU only and refuses remote model loading. It prints a transcript,
segment timestamps, elapsed times, real-time factor, process peak memory, and
optionally word-error rate against a supplied reference. Treat terminal output
and references as private. This is a baseline model, not a quality guarantee:
inspect text and timestamps, especially around overlapping chunks.

## Local translation benchmark

The Phase 3 benchmark checks the local Ollama model, transcribes a supplied
English video, and translates its timestamped segments to Bulgarian:

```powershell
npm run benchmark:translation -- 'C:\Videos\english sample.mp4'
```

The default model is `translategemma:4b`. To use the optional local Qwen model
instead, add `--model qwen3:4b` after the video path.

See [SETUP.md](SETUP.md) for installing Ollama, disabling its cloud features,
downloading the local model and running the test. The benchmark prints both
transcripts and translations to the terminal; treat them as private. It does
not create subtitles or a video. Translation quality, timing and hardware fit
must still be checked with representative human speech.

## Local subtitle generation

After setting up the local Whisper and Ollama models, run:

```powershell
npm run subtitles:generate -- 'C:\Videos\english sample.mp4'
```

The command writes `english sample.bg.srt` beside the input without modifying
the video or overwriting an existing file. Use `--output <file.srt>` to select
another destination or `--model qwen3:4b` to select Qwen. Publication requires
a destination filesystem that supports hard links.

Subtitles prefer breaks at sentence and clause punctuation, falling back to
word breaks when needed. Nearby speech segments can be grouped to avoid a break
in the middle of a sentence. Each cue has at most two lines of 42 Unicode code
points. Split timings are estimated within the original segment timestamps
because Whisper does not provide word-level timestamps here. Missing ends and
overlaps may also require adjustments; warnings report these and potential
readability problems. Review the text and timing against the video. See
[SETUP.md](SETUP.md) for a manual smoke test and limitations.

## Burn subtitles into a video

After reviewing the SRT, run:

```powershell
npm run subtitles:render -- 'C:\Videos\english sample.mp4' 'C:\Videos\english sample.bg.srt'
```

The command writes `english sample.subtitled.mp4` beside the source. Use
`--output <file.mp4>` to select a different destination. It leaves both inputs
unchanged, never overwrites an existing output, and needs hard-link support in
the destination filesystem. FFmpeg must include the `subtitles` filter and
the `libx264` and AAC encoders. Video is CPU-encoded as H.264/yuv420p; all
audio tracks are re-encoded as AAC. Other input streams are not copied.

The SRT must be valid UTF-8 (a BOM is accepted), with sequential non-overlapping
cues inside the video duration, nonempty text and no invalid control characters.
Edited cues can have more than two lines or longer than 42 Unicode code points
per line; these produce readability warnings. Surrounding whitespace is allowed
and the original file is not rewritten. Dimensions must be even. Right-angle
rotation and non-square pixels are handled; unsupported display transforms are
rejected rather than resized.
HDR tone mapping is not provided. Review the rendered result in a player,
including its subtitles and audio tracks. See [SETUP.md](SETUP.md) for a
Windows smoke test and further limitations.

## Privacy and design

Processing is intended to remain local after dependencies and models are
downloaded: no paid APIs, cloud inference, uploads, telemetry, or cloud fallback.
Users supply their own local videos; social-media downloading is out of scope.
Keep media, generated files, private transcripts, models, secrets and caches
out of Git. `.gitignore` is a safeguard, not a guarantee: review `git status`
before every commit and keep private material in ignored directories.

FFmpeg/FFprobe are used for media handling. Transformers.js with a quantised,
CPU-capable local Whisper model is the transcription provider. Ollama's local
HTTP API with `translategemma:4b` is the default translation provider; the model
uses [Gemma Terms of Use](https://ai.google.dev/gemma/terms). The optional
`qwen3:4b` model is Apache-2.0. Translation quality and hardware fit need testing
on representative clips.
Transcription and translation use replaceable provider interfaces. The target hardware is
an Intel i5-8600K, GTX 1070 (8 GB VRAM), and 16 GB RAM; GPU use is not assumed.
Model downloads and Ollama installation are explicit user actions.

## Roadmap

0. Repository foundation and TypeScript tooling (complete).
1. FFmpeg detection, media inspection, and audio extraction (implemented).
2. Local Transformers.js/Whisper English transcription and benchmarking (complete).
3. Ollama setup and local English-to-Bulgarian translation (complete).
4. Subtitle segmentation, SRT generation, and validation (complete).
5. Burn subtitles into a shareable MP4 (complete).
6. End-to-end CLI (complete).
7. Translation quality, correction, caching, and performance (in progress).

Longer videos, additional languages, MKV subtitle tracks, GPU optimisation and
a GUI are later possibilities, not MVP features.
