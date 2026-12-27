import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../src/cli/help.js";

test("the default command and --help describe the current scope", () => {
  for (const args of [[], ["--help"]]) {
    const result = runCli(args);
    assert.equal(result.exitCode, 0);
    assert.match(
      result.output,
      /end-to-end video translation is not implemented/i,
    );
    assert.match(result.output, /usage:/i);
  }
});

test("unsupported arguments fail without pretending to process a video", () => {
  const result = runCli(["clip.mp4"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.output, /unknown arguments/i);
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
