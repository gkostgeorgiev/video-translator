import { performance } from "node:perf_hooks";
import { throwIfAborted } from "../media/process.js";
import {
  benchmarkTranscription,
  type TranscriptionBenchmark,
} from "../transcription/benchmark.js";
import { createOllamaTranslationProvider, OLLAMA_MODEL } from "./ollama.js";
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
  } = {},
): Promise<TranslationBenchmark> {
  throwIfAborted(signal);
  const translator =
    dependencies.translator ?? createOllamaTranslationProvider();
  await translator.checkAvailability(signal);
  throwIfAborted(signal);
  const transcription = await (
    dependencies.transcribe ?? benchmarkTranscription
  )(videoPath, undefined, signal);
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
    translationModel: OLLAMA_MODEL,
    translationSeconds: (performance.now() - started) / 1000,
  };
}
