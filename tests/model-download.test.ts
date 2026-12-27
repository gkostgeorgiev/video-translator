import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  downloadWhisperModel,
  MODEL_ID,
  MODEL_REVISION,
} from "../src/transcription/model.js";

test("downloads only pinned model files and does not overwrite an existing model", async (t) => {
  const parent = await mkdtemp(
    join(tmpdir(), "video-translator-download-test-"),
  );
  t.after(() => rm(parent, { recursive: true, force: true }));
  const target = join(parent, "model");
  const urls: string[] = [];
  await downloadWhisperModel(target, {
    fetchFile: async (url) => {
      urls.push(String(url));
      return new Response("model data", { status: 200 });
    },
  });
  assert.equal(urls.length, 7);
  assert.ok(
    urls.every((url) =>
      url.startsWith(
        `https://huggingface.co/${MODEL_ID}/resolve/${MODEL_REVISION}/`,
      ),
    ),
  );
  assert.equal(
    await readFile(join(target, "config.json"), "utf8"),
    "model data",
  );
  await assert.rejects(
    downloadWhisperModel(target, {
      fetchFile: async () =>
        assert.fail("existing model must not trigger a download"),
    }),
    /already exists/,
  );
});

test("failed downloads remove partial files and preserve unrelated files", async (t) => {
  const parent = await mkdtemp(
    join(tmpdir(), "video-translator-download-test-"),
  );
  t.after(() => rm(parent, { recursive: true, force: true }));
  const target = join(parent, "model");
  await writeFile(join(parent, "keep.txt"), "untouched");
  let count = 0;
  await assert.rejects(
    downloadWhisperModel(target, {
      fetchFile: async () =>
        new Response("body", { status: ++count === 2 ? 500 : 200 }),
    }),
    /HTTP 500/,
  );
  assert.deepEqual(await readdir(parent), ["keep.txt"]);
  assert.equal(await readFile(join(parent, "keep.txt"), "utf8"), "untouched");
});

test("cancelling a download removes its partial directory", async (t) => {
  const parent = await mkdtemp(
    join(tmpdir(), "video-translator-download-test-"),
  );
  t.after(() => rm(parent, { recursive: true, force: true }));
  const controller = new AbortController();
  await assert.rejects(
    downloadWhisperModel(join(parent, "model"), {
      signal: controller.signal,
      fetchFile: async () => {
        controller.abort();
        return new Response("partial");
      },
    }),
    { name: "AbortError" },
  );
  assert.deepEqual(await readdir(parent), []);
});
