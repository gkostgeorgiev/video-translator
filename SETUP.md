# Local setup

These steps assume Windows 11 with Node.js LTS (24 or newer), FFmpeg/FFprobe,
VS Code, and Git for Windows already installed.

```powershell
git clone https://github.com/gkostgeorgiev/video-translator.git
cd video-translator
code .
node --version
npm --version
git --version
ffmpeg -version
ffprobe -version
npm ci
```

If a verification command fails, check the existing installation and PATH.
The media adapter invokes FFmpeg and FFprobe locally; the main CLI remains
help-only. The separate transcription benchmark is described below.

Run the checks and help-only CLI:

```powershell
npm test
npm run typecheck
npm run lint
npm run format:check
npm run build
npm run dev -- --help
node dist/index.js --help
```

Use `npm run format` to apply formatting. `npm ci` installs dependencies from
the lockfile; it does not install Ollama or download AI models.

## Windows media adapter smoke test

The automated tests mock media processes. To exercise the installed FFmpeg and
FFprobe, choose a local video with audio whose path contains spaces and Cyrillic
characters. The following test inspects the video, extracts and validates
temporary audio, checks its cleanup, and compares the source file's SHA-256 hash
before and after. No output audio is retained.

Run these commands in **PowerShell**, not Git Bash, from the project directory.
Keep the same PowerShell window open for all steps. Replace the example project
directory below if yours differs, then build the adapter:

```powershell
Set-Location 'D:\Projects\video-translator'
npm run build
if ($LASTEXITCODE -ne 0) { throw "Build failed" }
```

Set the input to your actual video path. Use one pair of single quotes, with no
extra double quotes inside them. Run the two commands on separate lines:

```powershell
$env:VIDEO_TRANSLATOR_SMOKE_INPUT = 'C:\Videos\тестово видео.mp4'
Test-Path -LiteralPath $env:VIDEO_TRANSLATOR_SMOKE_INPUT
```

The second command must return `True`. If it returns `False`, check the path and
filename before proceeding. Record the source hash:

```powershell
$before = (Get-FileHash -LiteralPath $env:VIDEO_TRANSLATOR_SMOKE_INPUT -Algorithm SHA256).Hash
```

Paste the entire following block, including the `@'` and `'@` lines:

```powershell
@'
import assert from "node:assert/strict";
import { access, stat } from "node:fs/promises";
import { createMediaAdapter } from "./dist/media/media.js";

const adapter = createMediaAdapter();
await adapter.detectTools();
console.log("FFmpeg and FFprobe detected.");
const input = process.env.VIDEO_TRANSLATOR_SMOKE_INPUT;
const metadata = await adapter.inspectMedia(input);
console.log("Metadata:", metadata);
assert.ok(metadata.audioStreams.length, "The video must have an audio stream");
let temporaryPath;
await adapter.withExtractedAudio(input, metadata.audioStreams[0].index, async (path) => {
  temporaryPath = path;
  console.log("Extracted WAV bytes:", (await stat(path)).size);
});
await assert.rejects(access(temporaryPath), { code: "ENOENT" });
console.log("Temporary audio cleaned up.");
'@ | node --input-type=module
$smokeExit = $LASTEXITCODE
```

Confirm that the reported duration, dimensions, codec, frame rate, and audio
streams match the input; the WAV size should be greater than zero. The test
should print `Temporary audio cleaned up.` Finally, check the original file:

```powershell
$after = (Get-FileHash -LiteralPath $env:VIDEO_TRANSLATOR_SMOKE_INPUT -Algorithm SHA256).Hash
Remove-Item Env:\VIDEO_TRANSLATOR_SMOKE_INPUT
if ($before -ne $after) { throw "Source video changed" }
if ($smokeExit -ne 0) { throw "Media adapter smoke test failed" }
Write-Host "Source video unchanged."
```

This is a manual test; it is not run by `npm test`.

## Local English transcription benchmark

The initial model is the Apache-2.0
[`Xenova/whisper-tiny.en`](https://huggingface.co/Xenova/whisper-tiny.en)
candidate, pinned to revision `79fb389fc764e7c395bd330e9531d9d32ada7049`.
It is a small baseline, not a guarantee of accuracy. First download its
quantised files (about 41 MiB) once, from PowerShell in the project directory:

```powershell
npm run model:download
```

This command downloads only model files into the Git-ignored
`models\whisper-tiny.en` directory; it does not use a video. It refuses to
overwrite an existing model directory. Skip the command if it has already
completed. Model inference is CPU-only and cannot download models or send
audio to a remote service.

Choose a short local video containing **English speech**, then replace the
example path and run:

```powershell
npm run benchmark:transcription -- 'C:\Videos\english sample.mp4'
```

The first audio stream is extracted, transcribed, and cleaned up. The original
video is not modified. The command prints JSON containing the transcript and
segment timestamps; these may be private and can appear in terminal logs.
It also reports model-load and inference seconds, `realTimeFactor` (inference
seconds divided by audio seconds; below 1 is faster than real time), and
`peakProcessRssMiB` (peak memory of the Node process during its lifetime,
excluding FFmpeg).

To calculate word-error rate, provide your own UTF-8 reference transcript:

```powershell
npm run benchmark:transcription -- 'C:\Videos\english sample.mp4' --reference 'C:\Videos\reference.txt'
```

The score is edit distance divided by the number of reference words, after
lowercasing and ignoring punctuation except apostrophes within words. Zero is
an exact word match; scores can exceed 1. Check both the transcript and
timestamps manually, especially near 30-second chunk boundaries: overlaps can
cause missing or duplicated speech.
The command reads but does not create or alter the reference file. Keep private
transcripts and benchmark output out of Git.

Press Ctrl+C to request cancellation. FFmpeg stops promptly; an ongoing native
Whisper load or inference must finish before the temporary audio can be removed.
Manual tests with representative human speech are still needed to evaluate
quality and hardware fit.

## Later phases

Ollama installation and model selection belong to Phase 3, not initial setup.
Before selecting Qwen3 4B, verify its exact Ollama tag, licence, hardware fit,
and Bulgarian translation quality. No translation or model setup is implemented.
