import type {
  translateVideo,
  TranslationProgress,
} from "../translate-video.js";
import { isOllamaModel, type OllamaModel } from "../translation/ollama.js";

const help = `Video Translator

Usage: video-translator <video> [--output <file.mp4>] [--subtitles <file.srt>] [--model translategemma:4b|qwen3:4b] [--cache] [--review]
       video-translator --help

Transcribes local English speech, translates it into Bulgarian, and writes
an SRT and a new MP4 with burned-in subtitles. Existing files are not overwritten.
The default translation model is translategemma:4b.
--cache stores private subtitle results locally for reuse; --review pauses for editing.
`;

function progressMessage(event: TranslationProgress): string {
  switch (event.stage) {
    case "checking-media":
      return "Checking media and local tools...";
    case "checking-cache":
      return "Checking the optional local subtitle cache...";
    case "cache-hit":
      return "Reusing cached subtitles; transcription and translation were skipped.";
    case "checking-model":
      return "Checking the local translation model...";
    case "transcribing":
      return "Extracting audio and transcribing speech...";
    case "translating":
      return "Translating into Bulgarian...";
    case "segmenting":
      return "Creating subtitles...";
    case "reviewing":
      return "Review subtitles before rendering.";
    case "rendering":
      return "Rendering the subtitled video...";
    case "subtitles-ready":
      return [
        `Wrote ${event.cueCount} subtitle cues to ${event.outputPath}`,
        ...event.warnings.map((warning) => `Warning: ${warning}`),
      ].join("\n");
    case "timings":
      return `Time: subtitles ${event.subtitleSeconds.toFixed(1)}s; rendering ${event.renderSeconds.toFixed(1)}s; total ${event.totalSeconds.toFixed(1)}s (includes any review time).`;
  }
}

export async function runCli(
  args: readonly string[],
  signal?: AbortSignal,
  dependencies: {
    translate?: typeof translateVideo;
    report?: (message: string) => void;
    review?: (
      videoPath: string,
      subtitlePath: string,
      signal?: AbortSignal,
    ) => Promise<void>;
  } = {},
): Promise<{ output: string; exitCode: number }> {
  if (args.length === 0 || (args.length === 1 && args[0] === "--help")) {
    return { output: help, exitCode: 0 };
  }
  const video = args[0];
  if (!video || video.startsWith("--")) {
    return { output: `Invalid arguments.\n${help}`, exitCode: 1 };
  }
  let outputPath: string | undefined;
  let subtitlePath: string | undefined;
  let model: OllamaModel | undefined;
  let cache = false;
  let review = false;
  for (let index = 1; index < args.length; index++) {
    const option = args[index];
    if (option === "--cache" && !cache) {
      cache = true;
      continue;
    }
    if (option === "--review" && !review) {
      review = true;
      continue;
    }
    const value = args[++index];
    if (!value || value.startsWith("--")) {
      return { output: `Invalid arguments.\n${help}`, exitCode: 1 };
    }
    if (option === "--output" && outputPath === undefined) {
      outputPath = value;
    } else if (option === "--subtitles" && subtitlePath === undefined) {
      subtitlePath = value;
    } else if (
      option === "--model" &&
      model === undefined &&
      isOllamaModel(value)
    ) {
      model = value;
    } else {
      return { output: `Invalid arguments.\n${help}`, exitCode: 1 };
    }
  }
  const report =
    dependencies.report ?? ((message: string) => console.error(message));
  const translate =
    dependencies.translate ??
    (await import("../translate-video.js")).translateVideo;
  const options: {
    outputPath?: string;
    subtitlePath?: string;
    model?: OllamaModel;
    cache?: boolean;
    review?: boolean;
  } = { outputPath, subtitlePath, model };
  if (cache) options.cache = true;
  if (review) options.review = true;
  const reviewHandler = review
    ? (dependencies.review ?? (await import("./review.js")).reviewSubtitles)
    : undefined;
  const result = await translate(video, options, signal, {
    onProgress: (event) => report(progressMessage(event)),
    review: reviewHandler,
  });
  return {
    output: `Wrote subtitled video to ${result.outputPath}\nSubtitles: ${result.subtitlePath}\nReview subtitle text and timing against the original video.\n`,
    exitCode: 0,
  };
}
