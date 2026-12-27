import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { renderSubtitledVideo } from "../src/media/render.js";
import { generateSubtitles } from "../src/subtitles/generate.js";
import {
  translateVideo,
  type TranslationProgress,
} from "../src/translate-video.js";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "video-translator-pipeline-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const video = join(directory, "тест O'Brien.mp4");
  await writeFile(video, "original");
  return {
    directory,
    video,
    srt: join(directory, "тест O'Brien.bg.srt"),
    output: join(directory, "тест O'Brien.subtitled.mp4"),
  };
}

test("orchestrates subtitle generation and rendering with actual publication", async (t) => {
  const f = await fixture(t);
  const events: TranslationProgress[] = [];
  const probe = JSON.stringify({
    format: { duration: "3.0", format_name: "mov,mp4" },
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "h264",
        width: 320,
        height: 240,
        avg_frame_rate: "25/1",
      },
      {
        index: 1,
        codec_type: "audio",
        codec_name: "aac",
        sample_rate: "48000",
        channels: 1,
      },
    ],
  });
  const result = await translateVideo(
    f.video,
    { model: "qwen3:4b" },
    undefined,
    {
      checkMedia: async (video) => {
        assert.equal(video, f.video);
      },
      onProgress: (event) => events.push(event),
      generate: (video, options, signal, dependencies) =>
        generateSubtitles(video, options, signal, {
          ...dependencies,
          translate: async (_video, _signal, deps) => {
            assert.equal(deps?.model, "qwen3:4b");
            deps?.onStage?.("checking-model");
            deps?.onStage?.("transcribing");
            deps?.onStage?.("translating");
            return {
              transcription: {
                model: "whisper",
                revision: "test",
                device: "cpu",
                dtype: "q8",
                audioDurationSeconds: 3,
                mediaDurationSeconds: 3,
                modelLoadSeconds: 1,
                inferenceSeconds: 1,
                realTimeFactor: 1,
                peakProcessRssMiB: 1,
                transcript: {
                  text: "Hello",
                  segments: [{ text: "Hello", startSeconds: 0, endSeconds: 2 }],
                },
              },
              translation: {
                sourceLanguage: "en",
                targetLanguage: "bg",
                segments: [
                  {
                    sourceText: "Hello",
                    translatedText: "Здравей!",
                    startSeconds: 0,
                    endSeconds: 2,
                  },
                ],
              },
              translationModel: "qwen3:4b",
              translationSeconds: 1,
            };
          },
        }),
      render: (video, subtitles, options, signal) =>
        renderSubtitledVideo(video, subtitles, options, signal, {
          run: async (command, args) => {
            if (command === "ffprobe") return { stdout: probe, stderr: "" };
            assert.equal(command, "ffmpeg");
            await writeFile(args.at(-1)!, "rendered video");
            return { stdout: "", stderr: "" };
          },
        }),
    },
  );
  assert.equal(result.outputPath, f.output);
  assert.equal(result.subtitlePath, f.srt);
  assert.match(await readFile(f.srt, "utf8"), /Здравей!/);
  assert.equal(await readFile(f.output, "utf8"), "rendered video");
  assert.equal(await readFile(f.video, "utf8"), "original");
  assert.deepEqual(
    events.map((event) => event.stage),
    [
      "checking-media",
      "checking-model",
      "transcribing",
      "translating",
      "segmenting",
      "subtitles-ready",
      "rendering",
      "timings",
    ],
  );
  const timing = events.find((event) => event.stage === "timings");
  assert.ok(timing && timing.stage === "timings");
  assert.ok(timing.subtitleSeconds >= 0);
  assert.ok(timing.renderSeconds >= 0);
  assert.ok(timing.totalSeconds >= timing.renderSeconds);
  assert.equal(
    (await readdir(f.directory)).some((name) =>
      name.startsWith(".video-translator-"),
    ),
    false,
  );
});

test("optional review runs after subtitle publication and before rendering", async (t) => {
  const f = await fixture(t);
  const calls: string[] = [];
  await translateVideo(f.video, { review: true, cache: true }, undefined, {
    checkMedia: async () => {},
    generate: async (_video, options) => {
      assert.equal(options?.cache, true);
      await writeFile(f.srt, "draft");
      calls.push("generate");
      return { outputPath: f.srt, cueCount: 1, warnings: [] };
    },
    review: async (_video, path) => {
      assert.equal(await readFile(path, "utf8"), "draft");
      await writeFile(path, "corrected");
      calls.push("review");
    },
    render: async (_video, path) => {
      assert.equal(await readFile(path, "utf8"), "corrected");
      calls.push("render");
      return { outputPath: f.output };
    },
  });
  assert.deepEqual(calls, ["generate", "review", "render"]);
  await assert.rejects(
    translateVideo(f.video, { review: true }),
    /review handler/,
  );
});

test("cancelling review retains the subtitles and does not render", async (t) => {
  const f = await fixture(t);
  let rendered = false;
  await assert.rejects(
    translateVideo(f.video, { review: true }, undefined, {
      checkMedia: async () => {},
      generate: async () => {
        await writeFile(f.srt, "saved subtitles");
        return { outputPath: f.srt, cueCount: 1, warnings: [] };
      },
      review: async () => {
        const error = new Error("cancelled");
        error.name = "AbortError";
        throw error;
      },
      render: async () => {
        rendered = true;
        return { outputPath: f.output };
      },
    }),
    { name: "AbortError", message: new RegExp("Subtitles were saved") },
  );
  assert.equal(rendered, false);
  assert.equal(await readFile(f.srt, "utf8"), "saved subtitles");
});

test("checks both output collisions before expensive work", async (t) => {
  const f = await fixture(t);
  for (const existing of [f.srt, f.output]) {
    await writeFile(existing, "do not replace");
    let started = false;
    await assert.rejects(
      translateVideo(f.video, {}, undefined, {
        checkMedia: async () => {
          started = true;
        },
      }),
      /already exists/,
    );
    assert.equal(started, false);
    assert.equal(await readFile(existing, "utf8"), "do not replace");
    await rm(existing);
  }
});

test("does not generate subtitles when media preflight fails", async (t) => {
  const f = await fixture(t);
  let generated = false;
  await assert.rejects(
    translateVideo(f.video, {}, undefined, {
      checkMedia: async () => {
        throw new Error("unsupported video");
      },
      generate: async () => {
        generated = true;
        throw new Error("unexpected generation");
      },
    }),
    /unsupported video/,
  );
  assert.equal(generated, false);
  await assert.rejects(readFile(f.srt), { code: "ENOENT" });
});

test("retains and reports the SRT if rendering fails or is cancelled", async (t) => {
  const f = await fixture(t);
  for (const cancel of [false, true]) {
    const controller = new AbortController();
    let rendered = false;
    await assert.rejects(
      translateVideo(f.video, {}, controller.signal, {
        checkMedia: async () => {},
        generate: async () => {
          await writeFile(f.srt, "saved subtitles");
          if (cancel) controller.abort();
          return { outputPath: f.srt, cueCount: 1, warnings: [] };
        },
        render: async () => {
          rendered = true;
          throw new Error("encoder failed");
        },
      }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes(`Subtitles were saved to ${f.srt}`) &&
        (cancel
          ? error.name === "AbortError"
          : error.message.includes("encoder failed")),
    );
    assert.equal(rendered, !cancel);
    assert.equal(await readFile(f.srt, "utf8"), "saved subtitles");
    await assert.rejects(readFile(f.output), { code: "ENOENT" });
    await rm(f.srt);
  }
});

test("validates output extensions and supports explicit destinations", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    translateVideo(f.video, { outputPath: join(f.directory, "bad.avi") }),
    /\.mp4/,
  );
  await assert.rejects(
    translateVideo(f.video, { subtitlePath: join(f.directory, "bad.txt") }),
    /\.srt/,
  );
  const subtitlePath = join(f.directory, "custom.srt");
  const outputPath = join(f.directory, "custom.mp4");
  const result = await translateVideo(
    f.video,
    { subtitlePath, outputPath },
    undefined,
    {
      checkMedia: async () => {},
      generate: async (_video, options) => {
        assert.equal(options?.outputPath, subtitlePath);
        return { outputPath: subtitlePath, cueCount: 1, warnings: [] };
      },
      render: async (_video, subtitles, options) => {
        assert.equal(subtitles, subtitlePath);
        assert.equal(options?.outputPath, outputPath);
        return { outputPath };
      },
    },
  );
  assert.equal(result.subtitlePath, subtitlePath);
  assert.equal(result.outputPath, outputPath);
});
