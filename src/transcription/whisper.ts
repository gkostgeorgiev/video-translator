import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { env, pipeline } from "@huggingface/transformers";
import { abortError, throwIfAborted } from "../media/process.js";
import type {
  Transcript,
  TranscriptSegment,
  TranscriptionProvider,
} from "./types.js";

interface WhisperPipeline {
  (
    audio: Float32Array,
    options: {
      return_timestamps: true;
      chunk_length_s: number;
      stride_length_s: number;
    },
  ): Promise<unknown>;
  dispose(): Promise<void>;
}

type PipelineLoader = (modelDirectory: string) => Promise<WhisperPipeline>;

async function loadPipeline(modelDirectory: string): Promise<WhisperPipeline> {
  env.allowRemoteModels = false;
  const info = await stat(modelDirectory);
  if (!info.isDirectory())
    throw new Error("Whisper model path must be a directory");
  return pipeline("automatic-speech-recognition", modelDirectory, {
    device: "cpu",
    dtype: "q8",
    local_files_only: true,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseTranscript(result: unknown): Transcript {
  if (
    !isRecord(result) ||
    typeof result.text !== "string" ||
    !Array.isArray(result.chunks)
  ) {
    throw new Error("Whisper returned an invalid timestamped transcript");
  }
  const segments: TranscriptSegment[] = result.chunks.map((chunk: unknown) => {
    if (
      !isRecord(chunk) ||
      typeof chunk.text !== "string" ||
      !Array.isArray(chunk.timestamp) ||
      chunk.timestamp.length !== 2
    ) {
      throw new Error("Whisper returned an invalid timestamped segment");
    }
    const [start, end]: unknown[] = chunk.timestamp;
    if (
      typeof start !== "number" ||
      !Number.isFinite(start) ||
      start < 0 ||
      (end !== null &&
        (typeof end !== "number" || !Number.isFinite(end) || end < start))
    ) {
      throw new Error("Whisper returned invalid segment timestamps");
    }
    return { startSeconds: start, endSeconds: end, text: chunk.text };
  });
  if (result.text.trim() !== "" && segments.length === 0) {
    throw new Error("Whisper returned text without timestamps");
  }
  return { text: result.text, segments };
}

export async function createWhisperProvider(
  modelDirectory: string,
  signal?: AbortSignal,
  loader: PipelineLoader = loadPipeline,
): Promise<TranscriptionProvider> {
  throwIfAborted(signal);
  if (typeof modelDirectory !== "string" || modelDirectory.trim() === "") {
    throw new Error("A local Whisper model directory is required");
  }
  const transcriber = await loader(resolve(modelDirectory));
  if (signal?.aborted) {
    try {
      await transcriber.dispose();
    } catch (error) {
      throw new AggregateError(
        [abortError(), error],
        "Model loading was cancelled and model cleanup failed",
        { cause: error },
      );
    }
    throwIfAborted(signal);
  }
  return {
    async transcribe(audio, transcribeSignal) {
      throwIfAborted(transcribeSignal);
      if (!(audio instanceof Float32Array) || audio.length === 0) {
        throw new Error("Audio must contain 16 kHz mono samples");
      }
      for (const sample of audio) {
        if (!Number.isFinite(sample) || sample < -1 || sample > 1) {
          throw new Error("Audio contains an invalid PCM sample");
        }
      }
      const result = await transcriber(audio, {
        return_timestamps: true,
        chunk_length_s: 30,
        stride_length_s: 3,
      });
      throwIfAborted(transcribeSignal);
      return parseTranscript(result);
    },
    async dispose() {
      await transcriber.dispose();
    },
  };
}
