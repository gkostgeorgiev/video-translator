# Create a video with burned-in Bulgarian subtitles

This guide uses **Git Bash on Windows**. It takes you from an English-language
video to two new files:

- A `.bg.srt` file containing editable Bulgarian subtitles.
- A `.subtitled.mp4` video with those subtitles permanently burned into the
  picture. They cannot be switched off in a video player.

The original video is not modified. Translation and timing are estimates, so
review the subtitles and finished video before sharing. Start with a short
clip, ideally five minutes or less.

## 1. One-time setup

If you have already installed the dependencies and both models, you can skip
to [section 2](#2-choose-your-video).

### Open the project in Git Bash

Open Git Bash and run:

```bash
cd "$(cygpath -u 'my-computer\video-translator')"
```

If your project is in a different folder, replace the path inside the single
quotes. Keep this Git Bash window open while following the guide.

Check the installed tools:

```bash
node --version
npm --version
ffmpeg -version
ffprobe -version
```

You need Node.js 24 LTS or newer, npm, FFmpeg and FFprobe. If a command is not
found, check the installation and Windows PATH, then open a new Git Bash window.
See [SETUP.md](SETUP.md) for further setup details.

Install the project's Node.js dependencies:

```bash
npm ci
```

This downloads dependencies but does **not** install Ollama or either AI model.

### Set up Whisper

The local Whisper model transcribes the English audio. Download it once:

```bash
npm run model:download
```

The download is about 41 MiB and is saved in `models\whisper-tiny.en` inside
the project. If you have already downloaded it successfully, skip this command:
it refuses to overwrite an existing model directory. Inference uses the local
model and runs on the CPU.

### Set up Ollama and the translation model

1. If Ollama is not installed, install it from the official
   [Ollama download page](https://ollama.com/download) and start it.
2. Disable cloud features: quit Ollama, set the Windows **user** environment
   variable `OLLAMA_NO_CLOUD` to `1`, and restart Ollama. Follow
   [Ollama's local-only instructions](https://docs.ollama.com/faq#how-do-i-disable-ollama-cloud-features)
   if needed. Setting the variable only in Git Bash does not change an already
   running Ollama server.
3. In a new Git Bash window, check that Ollama is available and the local
   service responds:

   ```bash
   ollama list
   ```

4. If `translategemma:4b` is not listed, download it once:

   ```bash
   ollama pull translategemma:4b
   ```

   The model is approximately 3.3 GB and is subject to the
   [Gemma Terms of Use](https://ai.google.dev/gemma/terms). It is the default
   local translation model. Do not select a cloud model.

If you opened a new Git Bash window, return to the project folder using the
`cd` command above. After dependencies and models are downloaded, processing
is local; the application does not upload your video or use cloud inference.

## 2. Choose your video

In Git Bash, return to the project folder if necessary:

```bash
cd "$(cygpath -u 'my-computer\video-translator')"
```

Set `VIDEO` to your own local video. Replace the example Windows path **inside
the single quotes**:

```bash
VIDEO="$(cygpath -u 'C:\Videos\english sample.mp4')"
```

Paths containing spaces and Cyrillic characters are supported. Check the
selection:

```bash
test -f "$VIDEO" && echo 'Video found' || echo 'Video not found: check the path'
```

Continue only if it says **Video found**. The video needs an audio stream with
English speech. The commands below use the `VIDEO` variable in this Git Bash
window; if you open another window, set it again.

## 3. Choose and check the output paths

These commands select the default names beside your source video:

```bash
SRT="${VIDEO%.*}.bg.srt"
OUTPUT="${VIDEO%.*}.subtitled.mp4"
printf 'Subtitle file: %s\nVideo output:  %s\n' "$SRT" "$OUTPUT"
```

Check that neither output already exists:

```bash
for path in "$SRT" "$OUTPUT"; do
  if [ -e "$path" ]; then
    echo "Already exists: $path"
  else
    echo "Available: $path"
  fi
done
```

**Both paths must be available.** The application never overwrites existing
files. If either exists, choose new names and run the check again. For example:

```bash
SRT="${VIDEO%.*}.review-2.bg.srt"
OUTPUT="${VIDEO%.*}.review-2.subtitled.mp4"
```

The output folders must already exist and their filesystems must support hard
links. The default names use the source video's folder.

## 4. Generate, review and render

Run the following command in the same Git Bash window:

```bash
npm run dev -- "$(cygpath -w "$VIDEO")" --review --subtitles "$(cygpath -w "$SRT")" --output "$(cygpath -w "$OUTPUT")"
```

The application checks the local tools and model, extracts temporary audio,
transcribes it, translates the text and writes the SRT. Processing may take
several minutes. The terminal prints progress, warnings and the SRT path.

When it says **“Press Enter after editing to validate and render, or q to
cancel”**, leave that window open:

1. Open the printed SRT path in Notepad, VS Code or another text editor. You
   can find it beside the original video in File Explorer.
2. Compare the Bulgarian text and its timing against the original video. Edit
   and save the SRT as **UTF-8**.
3. Return to the waiting Git Bash window and press **Enter**.
4. If validation reports an error, correct the file, save it and press Enter
   again. Readability warnings do not prevent rendering.
5. After successful validation, wait for the MP4 to finish rendering.

To cancel at the review prompt, type `q` and press Enter. The saved SRT remains
available. To request cancellation during processing, press **Ctrl+C**; an
ongoing native Whisper operation must finish before cleanup can complete.
If cancellation or rendering fails after the SRT is saved, see
[section 7](#7-render-an-existing-or-corrected-srt).

To render immediately without pausing for editing, omit `--review` from the
command. You can still edit the saved SRT later and render a new MP4.

The default translation model is `translategemma:4b`. To try the optional
local Qwen model instead, first download it once:

```bash
ollama pull qwen3:4b
```

Then add `--model qwen3:4b` to the command in this section. Qwen's results and
performance should also be checked against the original speech.

### What may I change in the SRT?

You may correct words and punctuation, change line breaks and adjust timings.
Unlike automatically generated subtitles, **edited cues may have more than
two lines, lines longer than 42 characters, and spaces at either end of a
line**. More than two lines or a line longer than 42 Unicode code points
produces a warning, not an error. Long or numerous lines may still be harder
to read or cover too much of the picture.

Keep the SRT structure valid. For example:

```text
1
00:00:00,000 --> 00:00:03,000
Здравейте!
Това е пример
с три реда.

2
00:00:03,000 --> 00:00:05,000
Следващият надпис.
```

- Number cues consecutively starting at `1`, and leave **one blank line**
  between cues. Do not put an empty line inside a cue.
- Use timestamps like `00:00:03,000`, including three digits after the comma
  and spaces around `-->`.
- Each cue needs nonempty text and an end time later than its start. Cues must
  not overlap or extend past the video's duration.
- Keep the file valid UTF-8; a UTF-8 BOM is accepted. Invalid control
  characters and files larger than 4 MiB are rejected.

Warnings about reading speed, duration or estimated split timings are
suggestions, not proof that the translation or timing is correct. Generated
subtitles prefer sentence endings, commas and ellipses, but may split longer
sentences for readability. Timings inside split segments are estimated, not
precise word-by-word alignment.

## 5. Check the finished files

After the command reports success, open the video and the SRT:

```bash
explorer.exe "$(cygpath -w "$OUTPUT")"
notepad.exe "$(cygpath -w "$SRT")"
```

Check that:

- The subtitles are visible, readable, correctly translated and reasonably
  timed throughout the video.
- The picture has the expected orientation and proportions.
- The audio is present, including any other audio tracks you need.

The MP4 is encoded as H.264 video with AAC audio. Audio tracks are re-encoded;
other input streams, such as existing subtitle tracks, are not copied. The
subtitle file and source video remain separate and unchanged by rendering.
Video dimensions must be even; unsupported display transforms are rejected
rather than resized. HDR tone mapping is not provided.

If you later correct the SRT, the existing MP4 does **not** update itself.
Render a new MP4 as described in section 7.

## 6. Optional: reuse generated subtitles with a cache

To enable caching, add `--cache` to the command in section 4:

```bash
npm run dev -- "$(cygpath -w "$VIDEO")" --review --cache --subtitles "$(cygpath -w "$SRT")" --output "$(cygpath -w "$OUTPUT")"
```

Caching is **off by default**. When enabled, generated subtitle text and
warnings are stored as plaintext in `.cache\video-translator` in the project
folder. Treat this as private data, keep it out of Git and delete the cache
when no longer needed. There is no automatic expiry.

If the video, models and other relevant inputs still match, a later run can
reuse the generated subtitles without retranscribing or retranslating. It
still checks local tools and models. Choose **new** SRT and MP4 output paths
for each run: existing files are not overwritten. Your edits to an SRT do not
change the cached original.

## 7. Render an existing or corrected SRT

Use this when you already have a saved SRT, including after cancelling review
or correcting a file later. This does **not** retranscribe or translate.
FFmpeg and FFprobe are still required; Ollama and the AI models are not
needed for this rendering-only command.

If you are in a new Git Bash window, return to the project folder and set
`VIDEO` and `SRT` to the existing files:

```bash
cd "$(cygpath -u 'my-computer\video-translator')"
VIDEO="$(cygpath -u 'C:\Videos\english sample.mp4')"
SRT="$(cygpath -u 'C:\Videos\english sample.bg.srt')"
```

Replace both example file paths. Then choose a **new**, non-existing MP4 name:

```bash
OUTPUT="${VIDEO%.*}.corrected.subtitled.mp4"
test -f "$VIDEO" && echo 'Video found' || echo 'Video not found'
test -f "$SRT" && echo 'SRT found' || echo 'SRT not found'
test -e "$OUTPUT" && echo 'Output already exists: choose another name' || echo 'Output path available'
```

Continue only if both inputs exist and the output path is available:

```bash
npm run subtitles:render -- "$(cygpath -w "$VIDEO")" "$(cygpath -w "$SRT")" --output "$(cygpath -w "$OUTPUT")"
```

The renderer validates the SRT and warns about long or extra lines, but does
not rewrite the SRT or source video. Open and check the new MP4 as in section 5. If the output already exists, change `OUTPUT` to another name and retry.
If an error says the MP4 was already written but cleanup failed, inspect that
output before retrying.

## 8. Troubleshooting

### `ollama: command not found`

This means Git Bash cannot find the **Ollama command**, not necessarily that
your model disappeared or the local service stopped. Installing a model again
will not fix a missing command. Check that Ollama is installed, restart Git
Bash after any installation or PATH change, and run:

```bash
command -v ollama
ollama list
```

If it is still missing, locate the Ollama installation in Windows and check
that its executable's folder is on your Windows PATH. Start Ollama from the
Windows Start menu if needed. If the command is found but cannot connect, check
that the local Ollama application/server is running. If the model is missing
from the list, use the pull command in section 1.

### `Output already exists`

Nothing was overwritten. Choose new `SRT` and `OUTPUT` names for a complete
run, or just a new `OUTPUT` name when rendering an existing SRT. You do not
need to delete your previous work.

### Subtitle validation failed

Check the reported cue number. Verify its number, timestamp format, text and
the blank lines around it; also check that its timing does not overlap another
cue or go beyond the video. Save as UTF-8 and retry. Long lines, extra lines
and surrounding spaces are allowed; their readability warnings are not errors.

### FFmpeg or FFprobe is missing, or rendering fails

Run `ffmpeg -version` and `ffprobe -version` in Git Bash. If either is not
found, fix its installation or PATH and open a new terminal. FFmpeg needs the
`subtitles` filter, `libx264` and AAC encoding support. Check the error message
for unsupported video dimensions or display transforms. If an SRT was already
saved, use section 7 rather than repeating transcription.

### The subtitles are inaccurate or too fast

These are local baseline models, not guaranteed translations. Correct the SRT
manually, compare it with the original speech and use section 7 to create a
new MP4. Readability warnings are helpful prompts, not accuracy scores.

For detailed prerequisites, constraints and additional smoke tests, see
[SETUP.md](SETUP.md).
