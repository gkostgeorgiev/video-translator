import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { ProcessRunner } from "../src/media/process.js";
import { renderSubtitledVideo } from "../src/media/render.js";

const srt = "1\n00:00:00,400 --> 00:00:02,400\nЗдравей свят!\n\n";

function probe(
  options: {
    rendered?: boolean;
    rotation?: boolean;
    badAspect?: boolean;
    missingAudio?: boolean;
  } = {},
): string {
  const {
    rendered = false,
    rotation = false,
    badAspect = false,
    missingAudio = false,
  } = options;
  return JSON.stringify({
    format: { duration: "3.0", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    streams: [
      {
        index: 0,
        codec_type: "video",
        codec_name: "h264",
        width: rendered && rotation ? 240 : 320,
        height: rendered && rotation ? 320 : 240,
        avg_frame_rate: "25/1",
        sample_aspect_ratio: badAspect
          ? "1:1"
          : rendered && rotation
            ? "1:2"
            : "2:1",
        ...(rotation && !rendered
          ? { side_data_list: [{ rotation: 90 }] }
          : {}),
      },
      {
        index: 1,
        codec_type: "audio",
        codec_name: rendered ? "aac" : "mp3",
        sample_rate: "48000",
        channels: 2,
      },
      ...(!missingAudio
        ? [
            {
              index: 2,
              codec_type: "audio",
              codec_name: "aac",
              sample_rate: "48000",
              channels: 1,
            },
          ]
        : []),
    ],
  });
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "video-translator-render-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const video = join(directory, "видео O'Brien.mp4");
  const subtitles = join(directory, "субтитри O'Brien.srt");
  const output = join(directory, "готово.mp4");
  await writeFile(video, "original video");
  await writeFile(subtitles, `\ufeff${srt}`, "utf8");
  return { directory, video, subtitles, output };
}

function runner(
  video: string,
  options: {
    rotation?: boolean;
    sourceProbe?: string;
    outputProbe?: string;
    expectedSrt?: string;
    onRender?: (args: string[], directory: string) => Promise<void>;
  } = {},
): ProcessRunner {
  return async (command, args, _signal, processOptions) => {
    if (command === "ffprobe") {
      return {
        stdout:
          args.at(-1) === video
            ? (options.sourceProbe ?? probe({ rotation: options.rotation }))
            : (options.outputProbe ??
              probe({ rendered: true, rotation: options.rotation })),
        stderr: "",
      };
    }
    assert.equal(command, "ffmpeg");
    const directory = processOptions?.cwd;
    assert.ok(directory);
    assert.equal(
      await readFile(join(directory, "subtitles.srt"), "utf8"),
      options.expectedSrt ?? srt,
    );
    assert.ok(args.includes(video));
    assert.ok(args.includes("0:a?"));
    assert.equal(
      args[args.indexOf("-vf") + 1],
      "subtitles=filename=subtitles.srt:charenc=UTF-8",
    );
    assert.equal(args[args.indexOf("-c:v") + 1], "libx264");
    assert.equal(args[args.indexOf("-c:a") + 1], "aac");
    await options.onRender?.(args, directory);
    await writeFile(args.at(-1)!, "rendered video");
    return { stdout: "", stderr: "" };
  };
}

test("renders validated subtitles and all audio tracks without modifying inputs", async (t) => {
  const f = await fixture(t);
  const result = await renderSubtitledVideo(
    f.video,
    f.subtitles,
    { outputPath: f.output },
    undefined,
    {
      run: runner(f.video, { rotation: true }),
    },
  );
  assert.equal(result.outputPath, f.output);
  assert.equal(await readFile(f.output, "utf8"), "rendered video");
  assert.equal(await readFile(f.video, "utf8"), "original video");
  assert.equal(await readFile(f.subtitles, "utf8"), `\ufeff${srt}`);
  assert.deepEqual(
    (await readdir(f.directory)).sort(),
    ["готово.mp4", "видео O'Brien.mp4", "субтитри O'Brien.srt"].sort(),
  );
});

test("renders edited extended layouts unchanged and reports readability warnings", async (t) => {
  const f = await fixture(t);
  const edited = `1\n00:00:00,400 --> 00:00:02,400\n  ${"а".repeat(43)}  \nВтори ред\nТрети ред\n\n`;
  await writeFile(f.subtitles, edited, "utf8");
  const warnings: string[] = [];
  await renderSubtitledVideo(
    f.video,
    f.subtitles,
    { outputPath: f.output },
    undefined,
    {
      run: runner(f.video, { expectedSrt: edited }),
      onWarning: (warning) => warnings.push(warning),
    },
  );
  assert.match(warnings.join("\n"), /Cue 1 has 3 lines/);
  assert.match(warnings.join("\n"), /line 1 has 43 characters/);
  assert.equal(await readFile(f.subtitles, "utf8"), edited);
  assert.equal(await readFile(f.video, "utf8"), "original video");
  assert.equal(await readFile(f.output, "utf8"), "rendered video");
});

test("rejects unsupported dimensions and display transforms before rendering", async (t) => {
  const f = await fixture(t);
  const oddDimensions = probe().replace('"width":320', '"width":321');
  const mirrored = probe().replace(
    '"sample_aspect_ratio":"2:1"',
    '"sample_aspect_ratio":"2:1","side_data_list":[{"rotation":0,"displaymatrix":"00000000: -65536 0 0\\n00000001: 0 65536 0\\n00000002: 0 0 1073741824"}]',
  );
  for (const [sourceProbe, message] of [
    [oddDimensions, /dimensions must be even/],
    [mirrored, /Unsupported video display matrix/],
  ] as const) {
    await assert.rejects(
      renderSubtitledVideo(
        f.video,
        f.subtitles,
        { outputPath: f.output },
        undefined,
        {
          run: runner(f.video, { sourceProbe }),
        },
      ),
      message,
    );
  }
});

test("refuses existing output and a publication collision during rendering", async (t) => {
  const f = await fixture(t);
  await writeFile(f.output, "existing");
  let called = false;
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      undefined,
      {
        run: async () => {
          called = true;
          throw new Error("unexpected");
        },
      },
    ),
    /already exists/,
  );
  assert.equal(called, false);
  await rm(f.output);
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      undefined,
      {
        run: runner(f.video, {
          onRender: async () => {
            await writeFile(f.output, "racing file");
          },
        }),
      },
    ),
    /already exists/,
  );
  assert.equal(await readFile(f.output, "utf8"), "racing file");
  assert.equal(
    (await readdir(f.directory)).some((name) =>
      name.startsWith(".video-translator-"),
    ),
    false,
  );
});

test("rejects malformed or non-UTF-8 subtitles before rendering", async (t) => {
  const f = await fixture(t);
  for (const content of [
    Buffer.from([0xff]),
    Buffer.from("invalid SRT"),
    Buffer.from("1\n00:00:00,000 --> 00:00:04,000\nLate\n"),
    Buffer.from("1\n00:00:00,000 --> 00:00:02,000\nBad\u0000text\n"),
    Buffer.from(
      "1\n00:00:00,000 --> 00:00:02,000\nFirst\n\n2\n00:00:01,000 --> 00:00:03,000\nSecond\n",
    ),
  ]) {
    await writeFile(f.subtitles, content);
    let rendered = false;
    await assert.rejects(
      renderSubtitledVideo(
        f.video,
        f.subtitles,
        { outputPath: f.output },
        undefined,
        {
          run: runner(f.video, {
            onRender: async () => {
              rendered = true;
            },
          }),
        },
      ),
    );
    assert.equal(rendered, false);
  }
});

test("rejects rendered output with changed aspect ratio or missing audio", async (t) => {
  const f = await fixture(t);
  for (const outputProbe of [
    probe({ rendered: true, badAspect: true }),
    probe({ rendered: true, missingAudio: true }),
  ]) {
    await assert.rejects(
      renderSubtitledVideo(
        f.video,
        f.subtitles,
        { outputPath: f.output },
        undefined,
        {
          run: runner(f.video, { outputProbe }),
        },
      ),
      /aspect ratio|audio tracks/,
    );
    await assert.rejects(readFile(f.output), { code: "ENOENT" });
    assert.equal(
      (await readdir(f.directory)).some((name) =>
        name.startsWith(".video-translator-"),
      ),
      false,
    );
  }
});

test("cancellation and process failure clean up staged files", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      controller.signal,
      {
        run: runner(f.video, {
          onRender: async () => {
            controller.abort();
          },
        }),
      },
    ),
    { name: "AbortError" },
  );
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      undefined,
      {
        run: runner(f.video, {
          onRender: async () => {
            throw new Error("encoder failed");
          },
        }),
      },
    ),
    /encoder failed/,
  );
  await assert.rejects(readFile(f.output), { code: "ENOENT" });
  assert.equal(
    (await readdir(f.directory)).some((name) =>
      name.startsWith(".video-translator-"),
    ),
    false,
  );
});

test("reports cleanup failures together with rendering errors", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      undefined,
      {
        run: runner(f.video, {
          onRender: async () => {
            throw new Error("encoder failed");
          },
        }),
        removeTempDirectory: async (directory) => {
          await rm(directory, { recursive: true });
          throw new Error("cleanup failed");
        },
      },
    ),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "encoder failed",
      ) &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "cleanup failed",
      ),
  );
});

test("reports cleanup failure after publishing without removing the output", async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    renderSubtitledVideo(
      f.video,
      f.subtitles,
      { outputPath: f.output },
      undefined,
      {
        run: runner(f.video),
        removeTempDirectory: async (directory) => {
          await rm(directory, { recursive: true });
          throw new Error("cleanup failed");
        },
      },
    ),
    /Output was written.*cleanup failed/,
  );
  assert.equal(await readFile(f.output, "utf8"), "rendered video");
});
