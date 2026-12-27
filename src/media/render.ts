import { stat, writeFile } from "node:fs/promises";
import { extname, join, parse, resolve } from "node:path";
import { cueLayoutWarnings } from "../subtitles/quality.js";
import { parseSrt, subtitleDurationMilliseconds } from "../subtitles/srt.js";
import { createMediaAdapter } from "./media.js";
import { assertNewOutput, publishNewFile } from "./output.js";
import {
  createProcessRunner,
  throwIfAborted,
  type ProcessRunner,
} from "./process.js";
import { readUtf8File } from "./read-utf8.js";
import type { MediaMetadata } from "./types.js";

const subtitleSizeLimit = 4 * 1024 * 1024;

export async function readSubtitles(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  return readUtf8File(path, "Subtitle", subtitleSizeLimit, signal);
}

function quarterTurns(video: MediaMetadata["video"]): number {
  const degrees = (((video.rotationDegrees ?? 0) % 360) + 360) % 360;
  const turns = Math.round(degrees / 90);
  if (Math.abs(degrees - turns * 90) > 0.01) {
    throw new Error("Video rotation must be a multiple of 90 degrees");
  }
  return turns % 4;
}

function validateDisplayMatrix(video: MediaMetadata["video"]): void {
  if (video.displayMatrix === undefined) return;
  const rows = video.displayMatrix.trim().split("\n");
  const values = rows.map((row) =>
    /^\s*[0-9a-f]+:\s*(-?\d+)\s+(-?\d+)\s+(-?\d+)\s*$/iu.exec(row),
  );
  if (values.length !== 3 || values.some((row) => row === null)) {
    throw new Error("Unsupported video display matrix");
  }
  const numbers = values.flatMap((row) => row!.slice(1).map(Number));
  const [a, b, u, c, d, v, x, y, w] = numbers;
  const close = (actual: number | undefined, expected: number): boolean =>
    actual !== undefined && Math.abs(actual - expected) <= 128;
  const turns = quarterTurns(video);
  const matrices = [
    [65536, 0, 0, 65536],
    [0, -65536, 65536, 0],
    [-65536, 0, 0, -65536],
    [0, 65536, -65536, 0],
  ];
  const expected = matrices[turns]!;
  if (
    !close(a, expected[0]!) ||
    !close(b, expected[1]!) ||
    !close(c, expected[2]!) ||
    !close(d, expected[3]!) ||
    u !== 0 ||
    v !== 0 ||
    x !== 0 ||
    y !== 0 ||
    w !== 1073741824
  ) {
    throw new Error(
      "Unsupported video display matrix; scaling, mirroring, and non-right-angle rotation are not supported",
    );
  }
}

function validateRenderedMedia(
  source: MediaMetadata,
  rendered: MediaMetadata,
): void {
  validateDisplayMatrix(rendered.video);
  const turns = quarterTurns(source.video);
  const rotated = turns % 2 === 1;
  const width = rotated ? source.video.height : source.video.width;
  const height = rotated ? source.video.width : source.video.height;
  const expectedSar = rotated
    ? 1 / (source.video.sampleAspectRatio ?? 1)
    : (source.video.sampleAspectRatio ?? 1);
  const actualSar = rendered.video.sampleAspectRatio ?? 1;
  if (
    rendered.video.codec !== "h264" ||
    !rendered.formatName?.split(",").includes("mp4") ||
    rendered.video.width !== width ||
    rendered.video.height !== height ||
    quarterTurns(rendered.video) !== 0 ||
    Math.abs(actualSar / expectedSar - 1) > 0.001
  ) {
    throw new Error(
      "Rendered video format, dimensions, orientation, or aspect ratio is invalid",
    );
  }
  if (
    rendered.audioStreams.length !== source.audioStreams.length ||
    rendered.audioStreams.some(
      (stream, index) =>
        stream.codec !== "aac" ||
        stream.channels !== source.audioStreams[index]?.channels,
    )
  ) {
    throw new Error(
      "Rendered video does not preserve all audio tracks and channels",
    );
  }
  if (
    Math.abs(rendered.durationSeconds - source.durationSeconds) >
    Math.max(0.25, 2 / source.video.frameRate)
  ) {
    throw new Error("Rendered video duration differs from the source");
  }
}

export async function renderSubtitledVideo(
  videoPath: string,
  subtitlePath: string,
  options: { outputPath?: string } = {},
  signal?: AbortSignal,
  dependencies: {
    run?: ProcessRunner;
    removeTempDirectory?: (path: string) => Promise<void>;
    onWarning?: (warning: string) => void;
  } = {},
): Promise<{ outputPath: string }> {
  throwIfAborted(signal);
  if (
    typeof videoPath !== "string" ||
    videoPath.trim() === "" ||
    videoPath.includes("\0")
  ) {
    throw new Error("A local video path is required");
  }
  if (
    typeof subtitlePath !== "string" ||
    subtitlePath.trim() === "" ||
    subtitlePath.includes("\0")
  ) {
    throw new Error("A local subtitle path is required");
  }
  const input = resolve(videoPath);
  const subtitle = resolve(subtitlePath);
  const output = renderedVideoOutputPath(input, options.outputPath);
  await assertNewOutput(output);
  const run = dependencies.run ?? createProcessRunner();
  const media = createMediaAdapter({ run });
  const source = await media.inspectMedia(input, signal);
  validateRenderableVideo(source);
  const srt = await readSubtitles(subtitle, signal);
  const cues = parseSrt(
    srt,
    subtitleDurationMilliseconds(source.durationSeconds),
    {
      allowExtendedLayout: true,
    },
  );
  for (const [index, cue] of cues.entries()) {
    for (const warning of cueLayoutWarnings(cue, index + 1)) {
      dependencies.onWarning?.(warning);
    }
  }
  throwIfAborted(signal);
  await publishNewFile(
    output,
    "render.mp4",
    async (directory, temporaryFile) => {
      await writeFile(join(directory, "subtitles.srt"), srt, {
        encoding: "utf8",
        flag: "wx",
        signal,
      });
      throwIfAborted(signal);
      await run(
        "ffmpeg",
        [
          "-nostdin",
          "-v",
          "error",
          "-n",
          "-protocol_whitelist",
          "file,pipe",
          "-i",
          input,
          "-map",
          `0:${source.video.index}`,
          "-map",
          "0:a?",
          "-vf",
          "subtitles=filename=subtitles.srt:charenc=UTF-8",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-fps_mode",
          "passthrough",
          "-c:a",
          "aac",
          "-movflags",
          "+faststart",
          temporaryFile,
        ],
        signal,
        { cwd: directory },
      );
      throwIfAborted(signal);
      if ((await stat(temporaryFile)).size === 0) {
        throw new Error("Rendered video is empty");
      }
      const rendered = await media.inspectMedia(temporaryFile, signal);
      validateRenderedMedia(source, rendered);
      throwIfAborted(signal);
    },
    signal,
    dependencies.removeTempDirectory,
  );
  return { outputPath: output };
}

export function renderedVideoOutputPath(
  input: string,
  outputPath?: string,
): string {
  const parsed = parse(input);
  const output = resolve(
    outputPath ?? join(parsed.dir, `${parsed.name}.subtitled.mp4`),
  );
  if (extname(output).toLowerCase() !== ".mp4") {
    throw new Error("Video output must have an .mp4 extension");
  }
  return output;
}

export function validateRenderableVideo(source: MediaMetadata): void {
  validateDisplayMatrix(source.video);
  const turns = quarterTurns(source.video);
  const width = turns % 2 ? source.video.height : source.video.width;
  const height = turns % 2 ? source.video.width : source.video.height;
  if (width % 2 || height % 2) {
    throw new Error(
      "Video dimensions must be even for H.264 yuv420p without resizing",
    );
  }
}
