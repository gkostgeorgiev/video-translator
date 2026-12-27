import { performance } from "node:perf_hooks";
import { createMediaAdapter } from "../media/media.js";
import { throwIfAborted } from "../media/process.js";
import { readWavSamples, SAMPLE_RATE } from "../media/wav.js";
import { DEFAULT_MODEL_DIRECTORY, MODEL_ID, MODEL_REVISION } from "./model.js";
import type { Transcript, TranscriptionProvider } from "./types.js";
import { createWhisperProvider } from "./whisper.js";

export interface TranscriptionBenchmark {
  model: string;
  revision: string;
  device: "cpu";
  dtype: "q8";
  audioDurationSeconds: number;
  mediaDurationSeconds: number;
  modelLoadSeconds: number;
  inferenceSeconds: number;
  realTimeFactor: number;
  peakProcessRssMiB: number;
  wordErrorRate?: number;
  transcript: Transcript;
}

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .replace(/’/gu, "'")
      .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? []
  );
}

export function wordErrorRate(reference: string, hypothesis: string): number {
  const expected = words(reference);
  const actual = words(hypothesis);
  if (expected.length === 0)
    throw new Error("Reference transcript has no words");
  let previous = Array.from({ length: actual.length + 1 }, (_, index) => index);
  for (let i = 0; i < expected.length; i++) {
    const current = [i + 1];
    for (let j = 0; j < actual.length; j++) {
      current.push(
        Math.min(
          previous[j + 1]! + 1,
          current[j]! + 1,
          previous[j]! + (expected[i] === actual[j] ? 0 : 1),
        ),
      );
    }
    previous = current;
  }
  return previous[actual.length]! / expected.length;
}

interface BenchmarkDependencies {
  media?: Pick<
    ReturnType<typeof createMediaAdapter>,
    "inspectMedia" | "withExtractedAudio"
  >;
  loadProvider?: (
    modelDirectory: string,
    signal?: AbortSignal,
  ) => Promise<TranscriptionProvider>;
  readAudio?: typeof readWavSamples;
}

export async function benchmarkTranscription(
  inputPath: string,
  reference?: string,
  signal?: AbortSignal,
  dependencies: BenchmarkDependencies = {},
): Promise<TranscriptionBenchmark> {
  throwIfAborted(signal);
  if (reference !== undefined && words(reference).length === 0) {
    throw new Error("Reference transcript has no words");
  }
  const media = dependencies.media ?? createMediaAdapter();
  const metadata = await media.inspectMedia(inputPath, signal);
  const stream = metadata.audioStreams[0];
  if (!stream) throw new Error("Media has no audio stream");

  return media.withExtractedAudio(
    inputPath,
    stream.index,
    async (path) => {
      const audio = await (dependencies.readAudio ?? readWavSamples)(
        path,
        signal,
      );
      throwIfAborted(signal);
      if (audio.length === 0) throw new Error("Extracted audio is empty");
      const audioDurationSeconds = audio.length / SAMPLE_RATE;
      const startedLoading = performance.now();
      const provider = await (
        dependencies.loadProvider ?? createWhisperProvider
      )(DEFAULT_MODEL_DIRECTORY, signal);
      const modelLoadSeconds = (performance.now() - startedLoading) / 1000;
      let outcome:
        | { ok: true; value: TranscriptionBenchmark }
        | { ok: false; error: unknown };
      try {
        throwIfAborted(signal);
        const startedInference = performance.now();
        const transcript = await provider.transcribe(audio, signal);
        const inferenceSeconds = (performance.now() - startedInference) / 1000;
        throwIfAborted(signal);
        const result: TranscriptionBenchmark = {
          model: MODEL_ID,
          revision: MODEL_REVISION,
          device: "cpu",
          dtype: "q8",
          audioDurationSeconds,
          mediaDurationSeconds: metadata.durationSeconds,
          modelLoadSeconds,
          inferenceSeconds,
          realTimeFactor: inferenceSeconds / audioDurationSeconds,
          peakProcessRssMiB: process.resourceUsage().maxRSS / 1024,
          transcript,
        };
        if (reference !== undefined)
          result.wordErrorRate = wordErrorRate(reference, transcript.text);
        outcome = { ok: true, value: result };
      } catch (error) {
        outcome = { ok: false, error };
      }
      try {
        await provider.dispose();
      } catch (error) {
        if (!outcome.ok) {
          throw new AggregateError(
            [outcome.error, error],
            "Transcription and model cleanup failed",
            {
              cause: error,
            },
          );
        }
        throw new Error("Whisper model cleanup failed", { cause: error });
      }
      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    },
    signal,
  );
}
