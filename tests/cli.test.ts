import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/cli/help.js";

test("the default command and --help describe the current scope", async () => {
  for (const args of [[], ["--help"]]) {
    const result = await runCli(args);
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /burned-in subtitles/i);
    assert.match(result.output, /usage:/i);
  }
});

test("invalid arguments fail before starting translation", async () => {
  for (const args of [
    ["--unknown"],
    ["clip.mp4", "--output"],
    ["clip.mp4", "--model", "unknown"],
    ["clip.mp4", "--subtitles", "a.srt", "--subtitles", "b.srt"],
    ["clip.mp4", "--cache", "--cache"],
    ["clip.mp4", "--review", "--review"],
  ]) {
    const result = await runCli(args);
    assert.equal(result.exitCode, 1);
    assert.match(result.output, /invalid arguments/i);
  }
});

test("main CLI forwards opt-in cache and review flags", async () => {
  const review = async () => {};
  const result = await runCli(["clip.mp4", "--cache", "--review"], undefined, {
    report: () => {},
    review,
    translate: async (_video, options, _signal, dependencies) => {
      assert.equal(options?.cache, true);
      assert.equal(options?.review, true);
      assert.equal(dependencies?.review, review);
      dependencies?.onProgress?.({ stage: "cache-hit" });
      return {
        outputPath: "out.mp4",
        subtitlePath: "out.srt",
        cueCount: 1,
        warnings: [],
      };
    },
  });
  assert.equal(result.exitCode, 0);
});

test("main CLI forwards paths and model and reports progress and warnings", async () => {
  const messages: string[] = [];
  const controller = new AbortController();
  const result = await runCli(
    [
      "clip.mp4",
      "--output",
      "result.mp4",
      "--subtitles",
      "result.srt",
      "--model",
      "qwen3:4b",
    ],
    controller.signal,
    {
      report: (message) => messages.push(message),
      translate: async (video, options, signal, dependencies) => {
        assert.equal(video, "clip.mp4");
        assert.deepEqual(options, {
          outputPath: "result.mp4",
          subtitlePath: "result.srt",
          model: "qwen3:4b",
        });
        assert.equal(signal, controller.signal);
        dependencies?.onProgress?.({ stage: "transcribing" });
        dependencies?.onProgress?.({
          stage: "subtitles-ready",
          outputPath: "result.srt",
          cueCount: 1,
          warnings: ["Review timing"],
        });
        dependencies?.onProgress?.({ stage: "rendering" });
        return {
          outputPath: "result.mp4",
          subtitlePath: "result.srt",
          cueCount: 1,
          warnings: ["Review timing"],
        };
      },
    },
  );
  assert.equal(result.exitCode, 0);
  assert.match(result.output, /result.mp4/);
  assert.match(messages.join("\n"), /transcribing speech/i);
  assert.match(messages.join("\n"), /Warning: Review timing/);
  assert.match(messages.join("\n"), /Rendering/i);
});

test("translation benchmark documents and validates model selection", () => {
  const script = fileURLToPath(
    new URL("../src/cli/benchmark-translation.ts", import.meta.url),
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
      encoding: "utf8",
    });

  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--model qwen3:4b\|translategemma:4b/);
  assert.match(help.stdout, /default translation model is translategemma:4b/);
  const invalid = run("video.mp4", "--model", "unknown");
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Unsupported translation model/);
  const missing = run("video.mp4", "--model");
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Usage:/);
});

test("render CLI documents usage and rejects malformed arguments", () => {
  const script = fileURLToPath(
    new URL("../src/cli/render-subtitles.ts", import.meta.url),
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
      encoding: "utf8",
    });
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /subtitles:render/);
  for (const args of [
    [],
    ["video.mp4"],
    ["video.mp4", "file.srt", "--output"],
  ]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /Usage:/);
  }
});
