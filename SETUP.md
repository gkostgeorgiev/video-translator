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
The main CLI and the separate benchmarks invoke local tools and models.

Run the checks and CLI help:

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

## Local English-to-Bulgarian translation benchmark

This benchmark does **not** require a manually written transcript or reference.
It first transcribes the video's English audio with Whisper, then translates the
timestamped text with Ollama. It prints the result but does not produce an SRT
file or video. The transcript and translation may be private.

1. If Ollama is not installed, install it from the official
   [Ollama download page](https://ollama.com/download) and start it. The
   project does not install it for you.
2. Disable Ollama cloud features before testing. On Windows, quit Ollama,
   add the user environment variable `OLLAMA_NO_CLOUD` with value `1` using
   Windows Environment Variables settings, and restart Ollama. See
   [Ollama's local-only instructions](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features).
   Changing a variable only in Git Bash does not affect an already running
   Ollama server.
3. In Git Bash or PowerShell, download the default local model once:

   ```text
   ollama pull translategemma:4b
   ```

   [TranslateGemma 4B](https://ollama.com/library/translategemma:4b) is about
   3.3 GB and is subject to the [Gemma Terms of Use](https://ai.google.dev/gemma/terms).
   Its quality and performance on your clips need to be tested.
   Do not select a cloud model.

   To try the optional Qwen model, also run:

   ```text
   ollama pull qwen3:4b
   ```

   [Qwen3 4B](https://ollama.com/library/qwen3:4b) is about 2.5 GB and
   Apache-2.0 licensed.

4. Ensure the Whisper model is installed as described above, then in **Git
   Bash**, from the project directory, set the path to your own short video
   containing English speech:

   ```bash
   cd 'D:\Projects\video-translator'
   VIDEO='C:\Videos\english sample.mp4'
   test -f "$VIDEO" && echo 'Video found' || echo 'Video not found'
   ```

   Replace both example paths if needed. Use one pair of single quotes, with
   no extra quotes inside. Continue only if it says `Video found`.

5. Run the benchmark:

   ```bash
   npm run benchmark:translation -- "$VIDEO"
   ```

   It connects only to `127.0.0.1:11434`, checks that `translategemma:4b` is a local
   GGUF model, and sends no audio to Ollama. It prints the original transcript
   and translated segments with their original timestamps, plus translation
   time. Output is not saved by the application; terminal logs can still retain
   it. Check the Bulgarian text and timestamps manually. A model can mistranslate,
   omit words, or struggle with segments that split sentences.

   To run the same clip with Qwen instead, use:

   ```bash
   npm run benchmark:translation -- "$VIDEO" --model qwen3:4b
   ```

   The result's `translationModel` identifies the selected model. TranslateGemma
   translates one segment per request using its recommended prompt, so it does
   not have the surrounding segments as context and may take longer. Compare
   both models' output against the video; no reference transcript is required.

If Ollama is unavailable or the model is missing, the command reports the
error before transcription. If translation fails or the model returns malformed
or incomplete output, the benchmark fails instead of producing partial results.
Ctrl+C requests cancellation; native Whisper inference must finish its current
call before cleanup. Qwen translates in bounded batches; TranslateGemma
translates segments individually. A single Ollama request times out after five
minutes.

## Local Bulgarian subtitle generation

After completing the Whisper and Ollama setup above, run these steps in the
same Git Bash window:

1. Select an English video. Replace the example path:

   ```bash
   cd 'D:\Projects\video-translator'
   VIDEO='C:\Videos\english sample.mp4'
   test -f "$VIDEO" && echo 'Video found' || echo 'Video not found'
   ```

2. Run the separate subtitle command:

   ```bash
   npm run subtitles:generate -- "$VIDEO"
   ```

   It transcribes and translates locally, then writes a UTF-8
   `english sample.bg.srt` beside the example video. It prints the actual
   output path and warnings. Processing can take several minutes; no
   handwritten transcript is needed. The input video is not modified.

3. Open the SRT file in a text editor or a video player and compare the
   Bulgarian text and timing with the video. Whisper supplies timestamps for
   entire speech segments, not individual words. The splitter prefers sentence
   endings, ellipses and commas, but can break at other words to keep subtitles
   readable. It may group nearby segments across gaps of up to 500 ms, subject
   to length and duration limits. Split cue timings are estimated from text
   length within each original segment; missing ends are estimated and
   overlapping ends are trimmed. Warnings also identify cues shorter than one
   second, longer than seven seconds, or exceeding 20 characters per second.
   These are review aids, not quality or timing guarantees.

The command refuses to overwrite an existing output. To choose another
destination or use Qwen instead, supply either or both options:

```bash
npm run subtitles:generate -- "$VIDEO" --output 'C:\Videos\alternate.bg.srt' --model qwen3:4b
```

The output directory must already exist and its filesystem must support hard
links. The file is staged in that directory and published without replacing an
existing destination. Segments with impossible timings, words longer than 42
Unicode code points, text longer than 10,000 UTF-16 code units, or invalid text
are rejected instead of silently dropped. Both translation and subtitle files
can be private; keep them out of Git.
Press Ctrl+C to request cancellation; native Whisper inference cannot be
interrupted mid-call.

## Windows subtitle rendering smoke test

Run this in PowerShell from the project directory. Choose an existing short
video and its reviewed UTF-8 SRT; the example paths include spaces and
Cyrillic characters. Replace them with your actual paths. The destination must
not already exist, and its directory must support hard links.

```powershell
$video = 'C:\Videos\тестово видео.mp4'
$srt = 'C:\Videos\тестово видео.bg.srt'
$output = 'C:\Videos\тестово видео subtitled.mp4'
Test-Path -LiteralPath $video
Test-Path -LiteralPath $srt
Test-Path -LiteralPath $output
```

The first two checks must be `True` and the last must be `False`. Record hashes,
render, and verify both inputs remain unchanged:

```powershell
$videoBefore = (Get-FileHash -LiteralPath $video -Algorithm SHA256).Hash
$srtBefore = (Get-FileHash -LiteralPath $srt -Algorithm SHA256).Hash
npm run subtitles:render -- $video $srt --output $output
if ($LASTEXITCODE -ne 0) { throw 'Rendering failed' }
if ((Get-FileHash -LiteralPath $video -Algorithm SHA256).Hash -ne $videoBefore) { throw 'Source video changed' }
if ((Get-FileHash -LiteralPath $srt -Algorithm SHA256).Hash -ne $srtBefore) { throw 'Source SRT changed' }
ffprobe -v error -show_streams -show_format -of json -i $output
if ($LASTEXITCODE -ne 0) { throw 'Output inspection failed' }
```

Open the MP4 in a player: check that the Bulgarian subtitles are visible and
correctly timed, the image has the same displayed proportions and orientation,
and each original audio track is available and audible. FFprobe should report
H.264 video and one AAC stream per original audio stream. Compare against
`ffprobe -v error -show_streams -show_format -of json -i $video` if needed.
This manual test is separate from the mocked automated tests.

The command uses the selected video stream and all audio streams; subtitles,
attachments and other input streams are not copied. Output is H.264/yuv420p
with AAC audio, using CPU encoding, and can take time. Even video dimensions
are required; no resize is performed. Square and non-square pixels and
right-angle rotation are supported, but mirrored, scaled or otherwise
nonstandard display matrices are rejected. HDR tone mapping is not implemented;
check colour and compatibility on the intended player. The SRT must have
sequential, non-overlapping cues within the video duration, nonempty text, no
invalid control characters, and valid UTF-8 (optionally with BOM). It is limited
to 4 MiB. Edited cues can have extra lines, long lines, and surrounding spaces;
more than two lines or 42 Unicode code points per line produce warnings rather
than errors. The input SRT is not rewritten. A failed render is not published;
cleanup errors are reported. Press Ctrl+C to cancel. A cleanup error after
publication reports that the output already exists, so inspect it before trying
again.

## End-to-end Git Bash smoke test

First complete the Whisper and Ollama model setup above. Choose a short video
containing English speech. In Git Bash, replace the example path with your
own; `/c/` means the Windows `C:\` drive:

```bash
cd /d/Projects/video-translator
VIDEO='/c/Videos/тестово видео.mp4'
test -f "$VIDEO" && echo 'Video found' || echo 'Video not found'
```

Continue only if the video is found. Check that the default output paths do
not already exist, then record the source hash:

```bash
SRT="${VIDEO%.*}.bg.srt"
OUTPUT="${VIDEO%.*}.subtitled.mp4"
test -e "$SRT" && echo 'SRT already exists' || echo 'SRT path available'
test -e "$OUTPUT" && echo 'Video output already exists' || echo 'Video output path available'
BEFORE=$(sha256sum "$VIDEO" | awk '{print $1}')
```

Both output paths must be available. Run the entire local pipeline:

```bash
npm run dev -- "$(cygpath -w "$VIDEO")"
```

The command prints progress, warnings, and both output paths. It can take
several minutes. Open the MP4 and SRT, compare them against the source, and
confirm that the Bulgarian text, timings, image proportions, orientation, and
audio tracks are acceptable:

```bash
explorer.exe "$(cygpath -w "$OUTPUT")"
notepad.exe "$(cygpath -w "$SRT")"
AFTER=$(sha256sum "$VIDEO" | awk '{print $1}')
test "$BEFORE" = "$AFTER" && echo 'Original unchanged' || echo 'WARNING: original changed'
```

The command above renders immediately after generating the SRT. To edit
before rendering, use `--review` or the separate commands described above.
Output paths can be selected with `--output` and `--subtitles`, and
`--model qwen3:4b` selects the optional model. Neither output is overwritten.
Rendering constraints from the previous section also apply.

If rendering fails or is cancelled after SRT publication, the error identifies
the retained SRT. After resolving the issue, retry rendering without repeating
transcription:

```bash
npm run subtitles:render -- "$(cygpath -w "$VIDEO")" "$(cygpath -w "$SRT")" --output "$(cygpath -w "$OUTPUT")"
```

If a cleanup failure reports that the MP4 was already written, inspect it
before choosing a different destination for any retry. Press Ctrl+C to
request cancellation; native Whisper inference cannot be interrupted mid-call.

### Optional review and cache

To review the generated SRT before rendering, add `--review` to the main
command. Once the SRT path is printed, edit and save that file in your
preferred editor, then return to the same Git Bash window and press Enter.
The application validates the edits and reports readability warnings; if
validation fails, correct the file and press Enter again. Enter `q` to cancel.
Extra lines, long lines, and surrounding spaces are accepted; layout and
readability warnings do not prevent rendering. The generated SRT is retained on
cancellation or failure.

To reuse generated subtitles in later runs, add `--cache`. It stores the
generated SRT text and warnings as plaintext in `.cache/video-translator`
under the current working directory. This is opt-in and has no automatic
expiry; delete that specific directory when its contents are no longer
needed. Treat it as private, and never commit it. The standalone
`subtitles:generate` command also accepts `--cache`.

The cache fingerprints the source video, local Whisper files, selected Ollama
model metadata, FFmpeg/FFprobe, runtime and pipeline code. It requires the
local tools and model to be available even on a hit. A changed input or model
produces a miss; a malformed cache entry is reported as an error. When
retrying with a cached result, choose new SRT and MP4 paths because outputs
are not overwritten. Editing an SRT does not alter its cached original.

For example, after choosing new, non-existing output paths:

```bash
npm run dev -- "$(cygpath -w "$VIDEO")" --cache --review --subtitles "$(cygpath -w "$SRT")" --output "$(cygpath -w "$OUTPUT")"
```

The command reports elapsed subtitle-generation, render and total times; total
includes any time spent reviewing. Warnings for fast or unusually timed cues
and text without Cyrillic characters are heuristics, not accuracy scores.
Compare the final video against the original speech.
