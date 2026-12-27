import { performance } from "node:perf_hooks";
import { throwIfAborted } from "../media/process.js";
import {
  benchmarkTranscription,
  type TranscriptionBenchmark,
} from "../transcription/benchmark.js";
import {
  createOllamaTranslationProvider,
  DEFAULT_OLLAMA_MODEL,
  type OllamaModel,
} from "./ollama.js";
import type { TranslatedTranscript, TranslationProvider } from "./types.js";

export interface TranslationBenchmark {
  transcription: TranscriptionBenchmark;
  translation: TranslatedTranscript;
  translationModel: string;
  translationSeconds: number;
}

export async function benchmarkTranslation(
  videoPath: string,
  signal?: AbortSignal,
  dependencies: {
    transcribe?: typeof benchmarkTranscription;
    translator?: TranslationProvider;
    model?: OllamaModel;
    onStage?: (
      stage: "checking-model" | "transcribing" | "translating",
    ) => void;
  } = {},
): Promise<TranslationBenchmark> {
  throwIfAborted(signal);
  const model = dependencies.model ?? DEFAULT_OLLAMA_MODEL;
  const translator =
    dependencies.translator ??
    createOllamaTranslationProvider(undefined, model);
  dependencies.onStage?.("checking-model");
  throwIfAborted(signal);
  await translator.checkAvailability(signal);
  throwIfAborted(signal);
  dependencies.onStage?.("transcribing");
  throwIfAborted(signal);
  const transcription = await (
    dependencies.transcribe ?? benchmarkTranscription
  )(videoPath, undefined, signal);
  throwIfAborted(signal);
  dependencies.onStage?.("translating");
  throwIfAborted(signal);
  const started = performance.now();
  const translation = await translator.translate(
    transcription.transcript,
    signal,
  );
  throwIfAborted(signal);
  return {
    transcription,
    translation,
    translationModel: model,
    translationSeconds: (performance.now() - started) / 1000,
  };
}
