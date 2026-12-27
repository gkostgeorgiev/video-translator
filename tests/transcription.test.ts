import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { env } from "@huggingface/transformers";
import {
  benchmarkTranscription,
  wordErrorRate,
} from "../src/transcription/benchmark.js";
import { createWhisperProvider } from "../src/transcription/whisper.js";
import type { TranscriptionProvider } from "../src/transcription/types.js";
import type { MediaMetadata } from "../src/media/types.js";

test("Whisper provider requests chunked timestamps and validates results", async () => {
  let disposed = false;
  const samples = new Float32Array([0.25, -0.5]);
  const provider = await createWhisperProvider("models", undefined, async () =>
    Object.assign(
      async (audio: Float32Array, options: unknown) => {
        assert.equal(audio, samples);
        assert.deepEqual(options, {
          return_timestamps: true,
          chunk_length_s: 30,
          stride_length_s: 3,
        });
        return {
          text: "Hello world.",
          chunks: [
            { text: "Hello", timestamp: [0, 0.5] },
            { text: " world.", timestamp: [0.5, null] },
          ],
        };
      },
      {
        dispose: async () => {
          disposed = true;
        },
      },
    ),
  );
  assert.deepEqual(await provider.transcribe(samples), {
    text: "Hello world.",
    segments: [
      { text: "Hello", startSeconds: 0, endSeconds: 0.5 },
      { text: " world.", startSeconds: 0.5, endSeconds: null },
    ],
  });
  await assert.rejects(
    provider.transcribe(new Float32Array([NaN])),
    /invalid PCM/,
  );
  await provider.dispose();
  assert.equal(disposed, true);
});

test("Whisper provider rejects malformed transcripts and invalid timestamps", async () => {
  const results: unknown[] = [
    { text: "hello" },
    { text: "hello", chunks: [] },
    { text: "hello", chunks: [{ text: "hello", timestamp: [2, 1] }] },
    { text: "hello", chunks: [{ text: "hello", timestamp: [0, Infinity] }] },
  ];
  const provider = await createWhisperProvider("models", undefined, async () =>
    Object.assign(async () => results.shift(), { dispose: async () => {} }),
  );
  for (let i = 0; i < 4; i++) {
    await assert.rejects(provider.transcribe(new Float32Array([0])));
  }
});

test("cancellation during model loading disposes the model", async () => {
  const controller = new AbortController();
  let disposed = false;
  await assert.rejects(
    createWhisperProvider("models", controller.signal, async () => {
      controller.abort();
      return Object.assign(async () => ({}), {
        dispose: async () => {
          disposed = true;
        },
      });
    }),
    { name: "AbortError" },
  );
  assert.equal(disposed, true);
});

test("cancellation during inference is surfaced once inference completes", async () => {
  const controller = new AbortController();
  const provider = await createWhisperProvider("models", undefined, async () =>
    Object.assign(
      async () => {
        controller.abort();
        return { text: "", chunks: [] };
      },
      { dispose: async () => {} },
    ),
  );
  await assert.rejects(
    provider.transcribe(new Float32Array([0]), controller.signal),
    {
      name: "AbortError",
    },
  );
  await provider.dispose();
});

test("loading an incomplete local model never attempts network access", async (t) => {
  const directory = await mkdtemp(
    join(tmpdir(), "video-translator-model-test-"),
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, "config.json"),
    JSON.stringify({ model_type: "whisper" }),
  );
  const oldFetch = env.fetch;
  const oldRemote = env.allowRemoteModels;
  let networkCalls = 0;
  env.fetch = async () => {
    networkCalls++;
    throw new Error("Network access forbidden");
  };
  try {
    await assert.rejects(createWhisperProvider(directory));
    assert.equal(networkCalls, 0);
    assert.equal(env.allowRemoteModels, false);
  } finally {
    env.fetch = oldFetch;
    env.allowRemoteModels = oldRemote;
  }
});

test("word error rate counts substitutions, insertions and deletions", () => {
  assert.equal(wordErrorRate("Hello, WORLD!", "hello world"), 0);
  assert.equal(wordErrorRate("Don't stop", "don’t stop"), 0);
  assert.equal(wordErrorRate("one two three", "one four three extra"), 2 / 3);
  assert.equal(wordErrorRate("one two", "one"), 0.5);
  assert.throws(() => wordErrorRate("... '", "hello"), /no words/);
});

test("benchmark selects audio, reports metrics, and disposes its provider", async () => {
  let disposed = false;
  const metadata: MediaMetadata = {
    durationSeconds: 2,
    video: { index: 0, codec: "h264", width: 10, height: 10, frameRate: 25 },
    audioStreams: [{ index: 4, codec: "aac", sampleRate: 48000, channels: 2 }],
  };
  const provider: TranscriptionProvider = {
    async transcribe(audio) {
      assert.equal(audio.length, 32000);
      return {
        text: "hello world",
        segments: [{ text: "hello world", startSeconds: 0, endSeconds: 2 }],
      };
    },
    async dispose() {
      disposed = true;
    },
  };
  const result = await benchmarkTranscription(
    "clip.mp4",
    "hello world",
    undefined,
    {
      media: {
        async inspectMedia() {
          return metadata;
        },
        async withExtractedAudio(_path, index, consume, signal) {
          assert.equal(index, 4);
          return consume("temp.wav", signal);
        },
      },
      readAudio: async () => new Float32Array(32000),
      loadProvider: async () => provider,
    },
  );
  assert.equal(result.audioDurationSeconds, 2);
  assert.equal(result.mediaDurationSeconds, 2);
  assert.equal(result.wordErrorRate, 0);
  assert.equal(result.device, "cpu");
  assert.ok(result.modelLoadSeconds >= 0);
  assert.ok(result.inferenceSeconds >= 0);
  assert.ok(result.peakProcessRssMiB > 0);
  assert.equal(disposed, true);
});

test("benchmark preserves inference and disposal errors", async () => {
  const metadata: MediaMetadata = {
    durationSeconds: 1,
    video: { index: 0, codec: "h264", width: 10, height: 10, frameRate: 25 },
    audioStreams: [{ index: 1, codec: "aac", sampleRate: 16000, channels: 1 }],
  };
  await assert.rejects(
    benchmarkTranscription("clip.mp4", undefined, undefined, {
      media: {
        async inspectMedia() {
          return metadata;
        },
        async withExtractedAudio(_path, _index, consume, signal) {
          return consume("temp.wav", signal);
        },
      },
      readAudio: async () => new Float32Array([0]),
      loadProvider: async () => ({
        async transcribe() {
          throw new Error("inference failed");
        },
        async dispose() {
          throw new Error("disposal failed");
        },
      }),
    }),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "inference failed",
      ) &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "disposal failed",
      ),
  );
});
