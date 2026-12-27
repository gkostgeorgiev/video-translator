import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createMediaAdapter } from "../src/media/media.js";
import type { ProcessRunner } from "../src/media/process.js";
import { readWavSamples } from "../src/media/wav.js";

const probeOutput = JSON.stringify({
  format: { duration: "12.5" },
  streams: [
    {
      index: 0,
      codec_type: "video",
      codec_name: "h264",
      width: 1920,
      height: 1080,
      avg_frame_rate: "30000/1001",
    },
    {
      index: 2,
      codec_type: "audio",
      codec_name: "aac",
      sample_rate: "48000",
      channels: 2,
    },
  ],
});

function wav(): Buffer {
  const buffer = Buffer.alloc(46);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(38, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(2, 40);
  return buffer;
}

test("reads and normalizes validated PCM WAV samples", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "video-translator-wav-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "audio.wav");
  const audio = wav();
  audio.writeInt16LE(-16384, 44);
  await writeFile(path, audio);
  assert.deepEqual(Array.from(await readWavSamples(path)), [-0.5]);
  const secondChunk = Buffer.alloc(10);
  secondChunk.write("data");
  secondChunk.writeUInt32LE(2, 4);
  secondChunk.writeInt16LE(16384, 8);
  const multipleChunks = Buffer.concat([audio, secondChunk]);
  multipleChunks.writeUInt32LE(multipleChunks.length - 8, 4);
  await writeFile(path, multipleChunks);
  assert.deepEqual(Array.from(await readWavSamples(path)), [-0.5, 0.5]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(readWavSamples(path, controller.signal), {
    name: "AbortError",
  });
});

async function sourceFile(t: TestContext): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "video-translator-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const input = join(directory, "видео с място.mp4");
  await writeFile(input, "source remains untouched");
  return input;
}

test("detects both tools and reports failures", async () => {
  const calls: string[] = [];
  const adapter = createMediaAdapter({
    run: async (command, args) => {
      calls.push(command);
      assert.deepEqual(args, ["-version"]);
      if (command === "ffprobe") throw new Error("ffprobe missing");
      return { stdout: "", stderr: "" };
    },
  });
  await assert.rejects(adapter.detectTools(), /ffprobe missing/);
  assert.deepEqual(calls, ["ffmpeg", "ffprobe"]);
});

test("inspects typed metadata using a local absolute path", async (t) => {
  const input = await sourceFile(t);
  const calls: string[][] = [];
  const adapter = createMediaAdapter({
    run: async (command, args) => {
      assert.equal(command, "ffprobe");
      calls.push(args);
      return { stdout: probeOutput, stderr: "" };
    },
  });
  assert.deepEqual(await adapter.inspectMedia(input), {
    durationSeconds: 12.5,
    video: {
      index: 0,
      codec: "h264",
      width: 1920,
      height: 1080,
      frameRate: 30000 / 1001,
    },
    audioStreams: [{ index: 2, codec: "aac", sampleRate: 48000, channels: 2 }],
  });
  assert.deepEqual(calls[0], [
    "-v",
    "error",
    "-protocol_whitelist",
    "file,pipe",
    "-show_format",
    "-show_streams",
    "-of",
    "json",
    "-i",
    input,
  ]);
});

test("ignores cover art and uses the nominal frame rate if the average is unavailable", async (t) => {
  const input = await sourceFile(t);
  const metadata = {
    format: { duration: "12.5" },
    streams: [
      {
        index: 3,
        codec_type: "video",
        codec_name: "mjpeg",
        width: 400,
        height: 400,
        disposition: { attached_pic: 1 },
      },
      {
        index: 0,
        codec_type: "video",
        codec_name: "h264",
        width: 1920,
        height: 1080,
        avg_frame_rate: "0/0",
        r_frame_rate: "25/1",
      },
    ],
  };
  const adapter = createMediaAdapter({
    run: async () => ({ stdout: JSON.stringify(metadata), stderr: "" }),
  });
  const result = await adapter.inspectMedia(input);
  assert.equal(result.video.index, 0);
  assert.equal(result.video.frameRate, 25);
});

test("inspects non-square pixels and display rotation metadata", async (t) => {
  const input = await sourceFile(t);
  const probe = JSON.parse(probeOutput) as {
    streams: Array<Record<string, unknown>>;
  };
  probe.streams[0]!.sample_aspect_ratio = "2:1";
  probe.streams[0]!.side_data_list = [{ rotation: -90 }];
  const adapter = createMediaAdapter({
    run: async () => ({ stdout: JSON.stringify(probe), stderr: "" }),
  });
  const result = await adapter.inspectMedia(input);
  assert.equal(result.video.sampleAspectRatio, 2);
  assert.equal(result.video.rotationDegrees, -90);
});

test("rejects malformed probe data and files without a video stream", async (t) => {
  const input = await sourceFile(t);
  const invalid = [
    "not json",
    "{}",
    JSON.stringify({ format: { duration: "1" }, streams: [] }),
    probeOutput.replace("30000/1001", "0/0"),
    probeOutput.replace('"width":1920', '"width":0'),
    probeOutput.replace('"sample_rate":"48000"', '"sample_rate":"N/A"'),
    probeOutput.replace('"duration":"12.5"', '"duration":"Infinity"'),
  ];
  for (const stdout of invalid) {
    const adapter = createMediaAdapter({
      run: async () => ({ stdout, stderr: "" }),
    });
    await assert.rejects(adapter.inspectMedia(input));
  }
  const adapter = createMediaAdapter({
    run: async () => {
      throw new Error("must not start");
    },
  });
  await assert.rejects(adapter.inspectMedia(join(input, "missing")));
  await assert.rejects(adapter.inspectMedia(""));
});

test("extracts a validated WAV, passes it to the consumer, and cleans up", async (t) => {
  const input = await sourceFile(t);
  let outputPath = "";
  const run: ProcessRunner = async (command, args) => {
    if (command === "ffprobe") return { stdout: probeOutput, stderr: "" };
    assert.equal(command, "ffmpeg");
    assert.deepEqual(args.slice(0, -1), [
      "-nostdin",
      "-v",
      "error",
      "-n",
      "-protocol_whitelist",
      "file,pipe",
      "-i",
      input,
      "-map",
      "0:2",
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      "-f",
      "wav",
    ]);
    const output = args.at(-1);
    assert.ok(output);
    outputPath = output;
    await writeFile(output, wav(), { flag: "wx" });
    return { stdout: "", stderr: "" };
  };
  const adapter = createMediaAdapter({ run });
  const result = await adapter.withExtractedAudio(input, 2, async (path) => {
    assert.equal(path, outputPath);
    assert.deepEqual(await readFile(path), wav());
    return "consumed";
  });
  assert.equal(result, "consumed");
  await assert.rejects(stat(outputPath), { code: "ENOENT" });
  assert.equal(await readFile(input, "utf8"), "source remains untouched");
});

test("rejects invalid selection, extraction errors, and malformed WAV output", async (t) => {
  const input = await sourceFile(t);
  let outputPath = "";
  let mode = "fail";
  let extractionCalls = 0;
  const adapter = createMediaAdapter({
    run: async (command, args) => {
      if (command === "ffprobe") return { stdout: probeOutput, stderr: "" };
      extractionCalls++;
      const output = args.at(-1);
      assert.ok(output);
      outputPath = output;
      if (mode === "fail") {
        await writeFile(output, "partial");
        throw new Error("ffmpeg failed");
      }
      if (mode === "missing") return { stdout: "", stderr: "" };
      const contents =
        mode === "empty"
          ? Buffer.alloc(0)
          : mode === "format"
            ? wav()
            : wav().subarray(0, 44);
      if (mode === "format") contents.writeUInt16LE(2, 22);
      await writeFile(output, contents);
      return { stdout: "", stderr: "" };
    },
  });
  const consume = async (): Promise<void> => assert.fail("consumer called");
  await assert.rejects(adapter.withExtractedAudio(input, -1, consume), /index/);
  await assert.rejects(
    adapter.withExtractedAudio(input, 0, consume),
    /does not exist/,
  );
  assert.equal(extractionCalls, 0);
  await assert.rejects(
    adapter.withExtractedAudio(input, 2, consume),
    /ffmpeg failed/,
  );
  await assert.rejects(stat(outputPath), { code: "ENOENT" });
  for (mode of ["empty", "truncated", "format", "missing"]) {
    await assert.rejects(adapter.withExtractedAudio(input, 2, consume));
    await assert.rejects(stat(outputPath), { code: "ENOENT" });
  }
});

test("cleans up after consumer failure and cancellation", async (t) => {
  const input = await sourceFile(t);
  let outputPath = "";
  const controller = new AbortController();
  const adapter = createMediaAdapter({
    run: async (command, args) => {
      if (command === "ffprobe") return { stdout: probeOutput, stderr: "" };
      const output = args.at(-1);
      assert.ok(output);
      outputPath = output;
      await writeFile(output, wav());
      return { stdout: "", stderr: "" };
    },
  });
  await assert.rejects(
    adapter.withExtractedAudio(input, 2, async () => {
      throw new Error("consumer failed");
    }),
    /consumer failed/,
  );
  await assert.rejects(stat(outputPath), { code: "ENOENT" });
  await assert.rejects(
    adapter.withExtractedAudio(
      input,
      2,
      async () => {
        controller.abort();
      },
      controller.signal,
    ),
    { name: "AbortError" },
  );
  await assert.rejects(stat(outputPath), { code: "ENOENT" });
});

test("cleans up partial audio when the extraction process is cancelled", async (t) => {
  const input = await sourceFile(t);
  const controller = new AbortController();
  let outputPath = "";
  const adapter = createMediaAdapter({
    run: async (command, args, signal) => {
      if (command === "ffprobe") return { stdout: probeOutput, stderr: "" };
      const output = args.at(-1);
      assert.ok(output);
      outputPath = output;
      assert.equal(signal, controller.signal);
      await writeFile(output, "partial");
      controller.abort();
      const error = new Error("cancelled");
      error.name = "AbortError";
      throw error;
    },
  });
  await assert.rejects(
    adapter.withExtractedAudio(
      input,
      2,
      async () => assert.fail("consumer called"),
      controller.signal,
    ),
    { name: "AbortError" },
  );
  await assert.rejects(stat(outputPath), { code: "ENOENT" });
});

test("surfaces cleanup failures without hiding an operation error", async (t) => {
  const input = await sourceFile(t);
  const adapter = createMediaAdapter({
    run: async (command, args) => {
      if (command === "ffprobe") return { stdout: probeOutput, stderr: "" };
      const output = args.at(-1);
      assert.ok(output);
      await writeFile(output, wav());
      return { stdout: "", stderr: "" };
    },
    removeTempDirectory: async (directory) => {
      await rm(directory, { recursive: true });
      throw new Error("cleanup failed");
    },
  });
  await assert.rejects(
    adapter.withExtractedAudio(input, 2, async () => "ok"),
    /cleanup failed/,
  );
  await assert.rejects(
    adapter.withExtractedAudio(input, 2, async () => {
      throw new Error("consumer failed");
    }),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "consumer failed",
      ) &&
      error.errors.some(
        (item: unknown) =>
          item instanceof Error && item.message === "cleanup failed",
      ),
  );
});
