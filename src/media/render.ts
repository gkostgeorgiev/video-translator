import { open, stat, writeFile } from "node:fs/promises";
import { extname, join, parse, resolve } from "node:path";
import { subtitleDurationMilliseconds, validateSrt } from "../subtitles/srt.js";
import { createMediaAdapter } from "./media.js";
import { assertNewOutput, publishNewFile } from "./output.js";
import {
  createProcessRunner,
  throwIfAborted,
  type ProcessRunner,
} from "./process.js";
import type { MediaMetadata } from "./types.js";

const subtitleSizeLimit = 4 * 1024 * 1024;

async function readSubtitles(
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const file = await open(path, "r");
  let outcome: { ok: true; text: string } | { ok: false; error: unknown };
  try {
    const info = await file.stat();
    if (!info.isFile())
      throw new Error("Subtitle input must be a regular file");
    if (info.size > subtitleSizeLimit)
      throw new Error("Subtitle file is too large");
    const chunks: Buffer[] = [];
    const buffer = Buffer.alloc(65536);
    let size = 0;
    while (true) {
      throwIfAborted(signal);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      size += bytesRead;
      if (size > subtitleSizeLimit)
        throw new Error("Subtitle file is too large");
      chunks.push(Buffer.from(buffer.subarray(0, bytesRead)));
    }
    throwIfAborted(signal);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(chunks),
      );
    } catch (error) {
      throw new Error("Subtitle file must be valid UTF-8", { cause: error });
    }
    outcome = { ok: true, text };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    await file.close();
  } catch (error) {
    if (!outcome.ok) {
      throw new AggregateError(
        [outcome.error, error],
        "Reading and closing subtitle file failed",
        { cause: error },
      );
    }
    throw error;
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.text;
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
  validateSrt(srt, subtitleDurationMilliseconds(source.durationSeconds));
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
