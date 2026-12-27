import { open, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createProcessRunner,
  throwIfAborted,
  type ProcessRunner,
} from "./process.js";
import type { AudioStream, MediaMetadata } from "./types.js";

interface MediaDependencies {
  run?: ProcessRunner;
  removeTempDirectory?: (path: string) => Promise<void>;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Malformed ffprobe output: expected an object");
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Malformed ffprobe output: invalid ${field}`);
  }
  return value;
}

function positiveNumber(value: unknown, field: string): number {
  if (
    (typeof value !== "string" && typeof value !== "number") ||
    (typeof value === "string" && value.trim() === "")
  ) {
    throw new Error(`Malformed ffprobe output: invalid ${field}`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`Malformed ffprobe output: invalid ${field}`);
  }
  return number;
}

function integer(value: unknown, field: string, minimum: number): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum
  ) {
    throw new Error(`Malformed ffprobe output: invalid ${field}`);
  }
  return value;
}

function frameRate(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(\d+)\/(\d+)$/.exec(value);
  if (!match) return undefined;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  const result = numerator / denominator;
  return numerator > 0 &&
    denominator > 0 &&
    Number.isFinite(result) &&
    result > 0
    ? result
    : undefined;
}

function parseMetadata(output: string): MediaMetadata {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch (error) {
    throw new Error("Malformed ffprobe output: invalid JSON", { cause: error });
  }
  const root = record(parsed);
  const format = record(root.format);
  if (!Array.isArray(root.streams)) {
    throw new Error("Malformed ffprobe output: missing streams");
  }
  const streams: Record<string, unknown>[] = root.streams.map(record);
  const video = streams.find((stream) => {
    if (stream.codec_type !== "video") return false;
    const disposition =
      stream.disposition === undefined ? undefined : record(stream.disposition);
    return disposition?.attached_pic !== 1;
  });
  if (!video) throw new Error("Media has no video stream");
  const videoFrameRate =
    frameRate(video.avg_frame_rate) ?? frameRate(video.r_frame_rate);
  if (videoFrameRate === undefined) {
    throw new Error("Malformed ffprobe output: invalid frame rate");
  }
  const audioStreams: AudioStream[] = streams
    .filter((stream) => stream.codec_type === "audio")
    .map((stream) => ({
      index: integer(stream.index, "audio stream index", 0),
      codec: text(stream.codec_name, "audio codec"),
      sampleRate: integer(
        positiveNumber(stream.sample_rate, "audio sample rate"),
        "audio sample rate",
        1,
      ),
      channels: integer(stream.channels, "audio channels", 1),
    }));

  return {
    durationSeconds: positiveNumber(format.duration, "duration"),
    video: {
      index: integer(video.index, "video stream index", 0),
      codec: text(video.codec_name, "video codec"),
      width: integer(video.width, "video width", 1),
      height: integer(video.height, "video height", 1),
      frameRate: videoFrameRate,
    },
    audioStreams,
  };
}

async function localFile(path: string): Promise<string> {
  if (typeof path !== "string" || path.trim() === "" || path.includes("\0")) {
    throw new Error("A local media file path is required");
  }
  const absolute = resolve(path);
  const info = await stat(absolute);
  if (!info.isFile()) throw new Error("Media input must be a regular file");
  return absolute;
}

async function validateWav(path: string): Promise<void> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    const header = Buffer.alloc(12);
    if (
      !info.isFile() ||
      (await file.read(header, 0, header.length, 0)).bytesRead !== 12 ||
      header.toString("ascii", 0, 4) !== "RIFF" ||
      header.toString("ascii", 8, 12) !== "WAVE" ||
      header.readUInt32LE(4) + 8 !== info.size
    ) {
      throw new Error("Extracted audio is not a valid WAV file");
    }

    let position = 12;
    let validFormat = false;
    let hasAudio = false;
    while (position + 8 <= info.size) {
      const chunk = Buffer.alloc(8);
      if ((await file.read(chunk, 0, 8, position)).bytesRead !== 8) break;
      const size = chunk.readUInt32LE(4);
      const next = position + 8 + size + (size % 2);
      if (next > info.size) throw new Error("Invalid WAV chunk size");
      const name = chunk.toString("ascii", 0, 4);
      if (name === "fmt ") {
        const format = Buffer.alloc(16);
        if (
          size < 16 ||
          (await file.read(format, 0, 16, position + 8)).bytesRead !== 16 ||
          format.readUInt16LE(0) !== 1 ||
          format.readUInt16LE(2) !== 1 ||
          format.readUInt32LE(4) !== 16000 ||
          format.readUInt32LE(8) !== 32000 ||
          format.readUInt16LE(12) !== 2 ||
          format.readUInt16LE(14) !== 16
        ) {
          throw new Error("Extracted WAV has an unexpected audio format");
        }
        validFormat = true;
      } else if (name === "data" && size >= 2 && size % 2 === 0) {
        hasAudio = true;
      }
      position = next;
    }
    if (!validFormat || !hasAudio || position !== info.size) {
      throw new Error("Extracted WAV is missing valid audio data");
    }
  } finally {
    await file.close();
  }
}

export function createMediaAdapter(dependencies: MediaDependencies = {}) {
  const run = dependencies.run ?? createProcessRunner();
  const removeTempDirectory =
    dependencies.removeTempDirectory ??
    ((path: string) => rm(path, { recursive: true, force: false }));

  async function detectTools(signal?: AbortSignal): Promise<void> {
    for (const command of ["ffmpeg", "ffprobe"]) {
      throwIfAborted(signal);
      await run(command, ["-version"], signal);
    }
  }

  async function inspectMedia(
    inputPath: string,
    signal?: AbortSignal,
  ): Promise<MediaMetadata> {
    throwIfAborted(signal);
    const input = await localFile(inputPath);
    throwIfAborted(signal);
    const result = await run(
      "ffprobe",
      [
        "-v",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        "-show_format",
        "-show_streams",
        "-of",
        "json",
        "-i",
        input,
      ],
      signal,
    );
    throwIfAborted(signal);
    return parseMetadata(result.stdout);
  }

  async function withExtractedAudio<T>(
    inputPath: string,
    audioStreamIndex: number,
    consume: (wavPath: string, signal?: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    if (!Number.isSafeInteger(audioStreamIndex) || audioStreamIndex < 0) {
      throw new Error("Audio stream index must be a non-negative integer");
    }
    const input = await localFile(inputPath);
    const metadata = await inspectMedia(input, signal);
    if (
      !metadata.audioStreams.some((stream) => stream.index === audioStreamIndex)
    ) {
      throw new Error(`Audio stream ${audioStreamIndex} does not exist`);
    }
    throwIfAborted(signal);
    const directory = await mkdtemp(join(tmpdir(), "video-translator-"));
    let outcome: { ok: true; value: T } | { ok: false; error: unknown };
    try {
      throwIfAborted(signal);
      const output = join(directory, "audio.wav");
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
          `0:${audioStreamIndex}`,
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-c:a",
          "pcm_s16le",
          "-f",
          "wav",
          output,
        ],
        signal,
      );
      throwIfAborted(signal);
      await validateWav(output);
      throwIfAborted(signal);
      const value = await consume(output, signal);
      throwIfAborted(signal);
      outcome = { ok: true, value };
    } catch (error) {
      outcome = { ok: false, error };
    }
    try {
      await removeTempDirectory(directory);
    } catch (error) {
      if (!outcome.ok) {
        throw new AggregateError(
          [outcome.error, error],
          "Audio extraction failed and temporary directory cleanup failed",
          { cause: error },
        );
      }
      throw new Error("Temporary audio directory cleanup failed", {
        cause: error,
      });
    }
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  }

  return { detectTools, inspectMedia, withExtractedAudio };
}
