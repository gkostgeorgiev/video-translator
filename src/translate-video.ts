import { resolve } from "node:path";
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
        | "checking-model"
        | "transcribing"
        | "translating"
        | "segmenting"
        | "rendering";
    }
  | {
      stage: "subtitles-ready";
      outputPath: string;
      cueCount: number;
      warnings: string[];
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
  } = {},
  signal?: AbortSignal,
  dependencies: {
    checkMedia?: typeof checkMedia;
    generate?: typeof generateSubtitles;
    render?: typeof renderSubtitledVideo;
    onProgress?: (event: TranslationProgress) => void;
  } = {},
): Promise<{
  outputPath: string;
  subtitlePath: string;
  cueCount: number;
  warnings: string[];
}> {
  throwIfAborted(signal);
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
  const subtitles = await (dependencies.generate ?? generateSubtitles)(
    input,
    { outputPath: subtitlePath, model: options.model },
    signal,
    { onStage: (stage) => dependencies.onProgress?.({ stage }) },
  );
  try {
    throwIfAborted(signal);
    dependencies.onProgress?.({ stage: "subtitles-ready", ...subtitles });
    throwIfAborted(signal);
    dependencies.onProgress?.({ stage: "rendering" });
    throwIfAborted(signal);
    await (dependencies.render ?? renderSubtitledVideo)(
      input,
      subtitlePath,
      { outputPath },
      signal,
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    const failure = new Error(
      `Video rendering did not complete: ${reason}. Subtitles were saved to ${subtitlePath}.`,
      { cause: error },
    );
    if (error instanceof Error && error.name === "AbortError") {
      failure.name = "AbortError";
    }
    throw failure;
  }
  return {
    outputPath,
    subtitlePath,
    cueCount: subtitles.cueCount,
    warnings: subtitles.warnings,
  };
}
