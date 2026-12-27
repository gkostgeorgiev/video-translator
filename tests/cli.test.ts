import assert from "node:assert/strict";
import { test } from "node:test";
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
