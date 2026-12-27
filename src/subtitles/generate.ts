import { writeFile } from "node:fs/promises";
import { extname, join, parse, resolve } from "node:path";
import { assertNewOutput, publishNewFile } from "../media/output.js";
import { throwIfAborted } from "../media/process.js";
import { benchmarkTranslation } from "../translation/benchmark.js";
import {
  DEFAULT_OLLAMA_MODEL,
  type OllamaModel,
} from "../translation/ollama.js";
import { createSubtitleCache } from "./cache.js";
import { translationQualityWarnings } from "./quality.js";
import { segmentSubtitles } from "./segment.js";
import { formatSrt, subtitleDurationMilliseconds, validateSrt } from "./srt.js";

export function subtitleOutputPath(input: string, outputPath?: string): string {
  const parsed = parse(input);
  const output = resolve(
    outputPath ?? join(parsed.dir, `${parsed.name}.bg.srt`),
  );
  if (extname(output).toLowerCase() !== ".srt") {
    throw new Error("Subtitle output must have an .srt extension");
  }
  return output;
}

export async function generateSubtitles(
  videoPath: string,
  options: { outputPath?: string; model?: OllamaModel; cache?: boolean } = {},
  signal?: AbortSignal,
  dependencies: {
    translate?: typeof benchmarkTranslation;
    createCache?: typeof createSubtitleCache;
    onStage?: (
      stage:
        | "checking-cache"
        | "cache-hit"
        | "checking-model"
        | "transcribing"
        | "translating"
        | "segmenting",
    ) => void;
  } = {},
): Promise<{ outputPath: string; cueCount: number; warnings: string[] }> {
  throwIfAborted(signal);
  if (typeof videoPath !== "string" || videoPath.trim() === "") {
    throw new Error("A video path is required");
  }
  const input = resolve(videoPath);
  const output = subtitleOutputPath(input, options.outputPath);
  await assertNewOutput(output);
  throwIfAborted(signal);
  let cache: Awaited<ReturnType<typeof createSubtitleCache>> | undefined;
  if (options.cache) {
    dependencies.onStage?.("checking-cache");
    throwIfAborted(signal);
    cache = await (dependencies.createCache ?? createSubtitleCache)(
      input,
      options.model ?? DEFAULT_OLLAMA_MODEL,
      signal,
    );
    const cached = await cache.read();
    throwIfAborted(signal);
    if (cached) {
      dependencies.onStage?.("cache-hit");
      throwIfAborted(signal);
      await publishNewFile(
        output,
        "subtitles.srt",
        async (_directory, temporaryFile) => {
          await writeFile(temporaryFile, cached.srt, {
            encoding: "utf8",
            flag: "wx",
            signal,
          });
        },
        signal,
      );
      return {
        outputPath: output,
        cueCount: cached.cueCount,
        warnings: cached.warnings,
      };
    }
  }
  const result = await (dependencies.translate ?? benchmarkTranslation)(
    input,
    signal,
    { model: options.model, onStage: dependencies.onStage },
  );
  throwIfAborted(signal);
  dependencies.onStage?.("segmenting");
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
  warnings.push(...translationQualityWarnings(result.translation));
  const srt = formatSrt(cues, durationMs);
  validateSrt(srt, durationMs);
  if (cache)
    await cache.write({ srt, durationMs, cueCount: cues.length, warnings });
  throwIfAborted(signal);
  await publishNewFile(
    output,
    "subtitles.srt",
    async (_directory, temporaryFile) => {
      await writeFile(temporaryFile, srt, {
        encoding: "utf8",
        flag: "wx",
        signal,
      });
    },
    signal,
  );
  return { outputPath: output, cueCount: cues.length, warnings };
}
