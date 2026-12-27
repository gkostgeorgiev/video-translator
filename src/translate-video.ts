import { resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { createMediaAdapter } from "./media/media.js";
import { assertNewOutput } from "./media/output.js";
import { throwIfAborted } from "./media/process.js";
import {
  renderedVideoOutputPath,
  renderSubtitledVideo,
  validateRenderableVideo,
} from "./media/render.js";
import { generateSubtitles, subtitleOutputPath } from "./subtitles/generate.js";
import type { OllamaModel } from "./translation/ollama.js";

export type TranslationProgress =
  | {
      stage:
        | "checking-media"
        | "checking-cache"
        | "cache-hit"
        | "checking-model"
        | "transcribing"
        | "translating"
        | "segmenting"
        | "reviewing"
        | "rendering";
    }
  | {
      stage: "subtitles-ready";
      outputPath: string;
      cueCount: number;
      warnings: string[];
    }
  | {
      stage: "timings";
      subtitleSeconds: number;
      renderSeconds: number;
      totalSeconds: number;
    };

async function checkMedia(input: string, signal?: AbortSignal): Promise<void> {
  const media = createMediaAdapter();
  await media.detectTools(signal);
  const metadata = await media.inspectMedia(input, signal);
  validateRenderableVideo(metadata);
  if (metadata.audioStreams.length === 0) {
    throw new Error("Media has no audio stream");
  }
}

export async function translateVideo(
  videoPath: string,
  options: {
    outputPath?: string;
    subtitlePath?: string;
    model?: OllamaModel;
    cache?: boolean;
    review?: boolean;
  } = {},
  signal?: AbortSignal,
  dependencies: {
    checkMedia?: typeof checkMedia;
    generate?: typeof generateSubtitles;
    render?: typeof renderSubtitledVideo;
    onProgress?: (event: TranslationProgress) => void;
    review?: (
      videoPath: string,
      subtitlePath: string,
      signal?: AbortSignal,
    ) => Promise<void>;
  } = {},
): Promise<{
  outputPath: string;
  subtitlePath: string;
  cueCount: number;
  warnings: string[];
}> {
  const started = performance.now();
  throwIfAborted(signal);
  const review = dependencies.review;
  if (options.review && !review) {
    throw new Error("Subtitle review requires an interactive review handler");
  }
  if (
    typeof videoPath !== "string" ||
    videoPath.trim() === "" ||
    videoPath.includes("\0")
  ) {
    throw new Error("A local video path is required");
  }
  const input = resolve(videoPath);
  const subtitlePath = subtitleOutputPath(input, options.subtitlePath);
  const outputPath = renderedVideoOutputPath(input, options.outputPath);
  await assertNewOutput(subtitlePath);
  await assertNewOutput(outputPath);
  throwIfAborted(signal);
  dependencies.onProgress?.({ stage: "checking-media" });
  throwIfAborted(signal);
  await (dependencies.checkMedia ?? checkMedia)(input, signal);
  throwIfAborted(signal);
  const subtitleStarted = performance.now();
  const generateOptions: {
    outputPath: string;
    model?: OllamaModel;
    cache?: boolean;
  } = {
    outputPath: subtitlePath,
    model: options.model,
  };
  if (options.cache) generateOptions.cache = true;
  const subtitles = await (dependencies.generate ?? generateSubtitles)(
    input,
    generateOptions,
    signal,
    { onStage: (stage) => dependencies.onProgress?.({ stage }) },
  );
  const subtitleSeconds = (performance.now() - subtitleStarted) / 1000;
  let renderSeconds: number;
  try {
    throwIfAborted(signal);
    dependencies.onProgress?.({ stage: "subtitles-ready", ...subtitles });
    throwIfAborted(signal);
    if (options.review && review) {
      dependencies.onProgress?.({ stage: "reviewing" });
      throwIfAborted(signal);
      await review(input, subtitlePath, signal);
      throwIfAborted(signal);
    }
    dependencies.onProgress?.({ stage: "rendering" });
    throwIfAborted(signal);
    const renderStarted = performance.now();
    await (dependencies.render ?? renderSubtitledVideo)(
      input,
      subtitlePath,
      { outputPath },
      signal,
    );
    renderSeconds = (performance.now() - renderStarted) / 1000;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failure = new Error(
      `Subtitle review or video rendering did not complete: ${reason}. Subtitles were saved to ${subtitlePath}.`,
      { cause: error },
    );
    if (error instanceof Error && error.name === "AbortError") {
      failure.name = "AbortError";
    }
    throw failure;
  }
  try {
    dependencies.onProgress?.({
      stage: "timings",
      subtitleSeconds,
      renderSeconds,
      totalSeconds: (performance.now() - started) / 1000,
    });
  } catch (error) {
    throw new Error(
      `Video was written to ${outputPath}, but reporting failed`,
      { cause: error },
    );
  }
  return {
    outputPath,
    subtitlePath,
    cueCount: subtitles.cueCount,
    warnings: subtitles.warnings,
  };
}
