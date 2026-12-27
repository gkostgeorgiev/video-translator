import { link, lstat, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, parse, resolve } from "node:path";
import { throwIfAborted } from "../media/process.js";
import { benchmarkTranslation } from "../translation/benchmark.js";
import type { OllamaModel } from "../translation/ollama.js";
import { segmentSubtitles } from "./segment.js";
import { formatSrt, subtitleDurationMilliseconds, validateSrt } from "./srt.js";

function isErrorCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

async function checkDestination(path: string): Promise<void> {
  const parent = await stat(dirname(path));
  if (!parent.isDirectory())
    throw new Error("Subtitle output parent is not a directory");
  try {
    await lstat(path);
  } catch (error) {
    if (isErrorCode(error, "ENOENT")) return;
    throw error;
  }
  throw new Error(`Subtitle output already exists: ${path}`);
}

async function writeSrt(
  path: string,
  srt: string,
  signal?: AbortSignal,
): Promise<void> {
  throwIfAborted(signal);
  const staging = await mkdtemp(join(dirname(path), ".video-translator-srt-"));
  let failure: unknown;
  let failed = false;
  let published = false;
  try {
    const temporaryFile = join(staging, "subtitles.srt");
    await writeFile(temporaryFile, srt, {
      encoding: "utf8",
      flag: "wx",
      signal,
    });
    throwIfAborted(signal);
    try {
      await link(temporaryFile, path);
    } catch (error) {
      if (isErrorCode(error, "EEXIST")) {
        throw new Error(`Subtitle output already exists: ${path}`, {
          cause: error,
        });
      }
      throw error;
    }
    published = true;
  } catch (error) {
    failure = error;
    failed = true;
  }
  try {
    await rm(staging, { recursive: true, force: false });
  } catch (error) {
    if (failed) {
      throw new AggregateError(
        [failure, error],
        "Subtitle generation and temporary-file cleanup failed",
        { cause: error },
      );
    }
    throw new Error(
      published
        ? `Subtitle file was written to ${path}, but temporary-file cleanup failed`
        : "Subtitle temporary-file cleanup failed",
      { cause: error },
    );
  }
  if (failed) throw failure;
}

export async function generateSubtitles(
  videoPath: string,
  options: { outputPath?: string; model?: OllamaModel } = {},
  signal?: AbortSignal,
  dependencies: { translate?: typeof benchmarkTranslation } = {},
): Promise<{ outputPath: string; cueCount: number; warnings: string[] }> {
  throwIfAborted(signal);
  if (typeof videoPath !== "string" || videoPath.trim() === "") {
    throw new Error("A video path is required");
  }
  const input = resolve(videoPath);
  const parsed = parse(input);
  const output = resolve(
    options.outputPath ?? join(parsed.dir, `${parsed.name}.bg.srt`),
  );
  if (extname(output).toLowerCase() !== ".srt") {
    throw new Error("Subtitle output must have an .srt extension");
  }
  await checkDestination(output);
  throwIfAborted(signal);
  const result = await (dependencies.translate ?? benchmarkTranslation)(
    input,
    signal,
    { model: options.model },
  );
  throwIfAborted(signal);
  subtitleDurationMilliseconds(result.transcription.audioDurationSeconds);
  subtitleDurationMilliseconds(result.transcription.mediaDurationSeconds);
  const durationSeconds = Math.min(
    result.transcription.audioDurationSeconds,
    result.transcription.mediaDurationSeconds,
  );
  const durationMs = subtitleDurationMilliseconds(durationSeconds);
  const { cues, warnings } = segmentSubtitles(
    result.translation,
    durationSeconds,
  );
  const srt = formatSrt(cues, durationMs);
  validateSrt(srt, durationMs);
  await writeSrt(output, srt, signal);
  return { outputPath: output, cueCount: cues.length, warnings };
}
