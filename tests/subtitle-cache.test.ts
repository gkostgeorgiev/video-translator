import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createSubtitleCache,
  type CachedSubtitles,
} from "../src/subtitles/cache.js";
import { generateSubtitles } from "../src/subtitles/generate.js";

const entry: CachedSubtitles = {
  srt: "1\n00:00:00,000 --> 00:00:02,000\nЗдравей!\n\n",
  durationMs: 3000,
  cueCount: 1,
  warnings: [],
};

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "video-translator-cache-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const video = join(directory, "тест.mp4");
  await writeFile(video, "video A");
  const cacheDirectory = join(directory, "cache");
  const dependencies = {
    directory: cacheDirectory,
    fingerprint: async (path: string, model: string) =>
      createHash("sha256")
        .update(await readFile(path))
        .update(model)
        .digest("hex"),
    inspect: async () => ({ durationSeconds: 3 }),
  };
  return { directory, video, cacheDirectory, dependencies };
}

test("reuses cached SRT and invalidates it for changed video or model", async (t) => {
  const f = await fixture(t);
  const original = await createSubtitleCache(
    f.video,
    "translategemma:4b",
    undefined,
    f.dependencies,
  );
  assert.equal(await original.read(), undefined);
  await assert.rejects(readdir(f.cacheDirectory), { code: "ENOENT" });
  await original.write(entry);
  assert.deepEqual(await original.read(), entry);
  await assert.rejects(original.write(entry), /already exists/);
  assert.deepEqual(await original.read(), entry);
  const differentModel = await createSubtitleCache(
    f.video,
    "qwen3:4b",
    undefined,
    f.dependencies,
  );
  assert.equal(await differentModel.read(), undefined);
  await writeFile(f.video, "video B");
  const differentVideo = await createSubtitleCache(
    f.video,
    "translategemma:4b",
    undefined,
    f.dependencies,
  );
  assert.equal(await differentVideo.read(), undefined);
  await assert.rejects(
    original.write(entry),
    /changed during subtitle generation/,
  );
});

test("cancellation prevents cache use", async (t) => {
  const f = await fixture(t);
  const cache = await createSubtitleCache(
    f.video,
    "translategemma:4b",
    undefined,
    f.dependencies,
  );
  await cache.write(entry);
  const controller = new AbortController();
  const cancelled = await createSubtitleCache(
    f.video,
    "translategemma:4b",
    controller.signal,
    f.dependencies,
  );
  controller.abort();
  await assert.rejects(cancelled.read(), { name: "AbortError" });
});

test("rejects malformed or out-of-range cache entries rather than using them", async (t) => {
  const f = await fixture(t);
  const cache = await createSubtitleCache(
    f.video,
    "translategemma:4b",
    undefined,
    f.dependencies,
  );
  await cache.write(entry);
  const name = (await readdir(f.cacheDirectory))[0];
  assert.ok(name);
  const path = join(f.cacheDirectory, name);
  await writeFile(path, "{broken");
  await assert.rejects(cache.read(), /cache JSON/);
  const key = name.slice(0, -5);
  await writeFile(
    path,
    JSON.stringify({ version: 1, key, ...entry, durationMs: 4000 }),
  );
  await assert.rejects(cache.read(), /cache content/);
  await writeFile(
    path,
    JSON.stringify({ version: 1, key, ...entry, cueCount: 2 }),
  );
  await assert.rejects(cache.read(), /cache cue count/);
  await writeFile(
    path,
    JSON.stringify({ version: 1, key, ...entry, warnings: ["\u001b[31m"] }),
  );
  await assert.rejects(cache.read(), /cache content/);
  await writeFile(
    path,
    JSON.stringify({ version: 1, key, ...entry, srt: "bad" }),
  );
  await assert.rejects(cache.read(), /cache SRT/);
});

test("opt-in cache skips repeated transcription and translation", async (t) => {
  const f = await fixture(t);
  let translations = 0;
  let cacheCreated = 0;
  const dependencies: NonNullable<Parameters<typeof generateSubtitles>[3]> = {
    createCache: (input, model, signal) => {
      cacheCreated++;
      return createSubtitleCache(input, model, signal, f.dependencies);
    },
    translate: async () => {
      translations++;
      return {
        transcription: {
          model: "whisper",
          revision: "test",
          device: "cpu",
          dtype: "q8",
          audioDurationSeconds: 3,
          mediaDurationSeconds: 3,
          modelLoadSeconds: 1,
          inferenceSeconds: 1,
          realTimeFactor: 1,
          peakProcessRssMiB: 1,
          transcript: {
            text: "Hello",
            segments: [{ text: "Hello", startSeconds: 0, endSeconds: 2 }],
          },
        },
        translation: {
          sourceLanguage: "en",
          targetLanguage: "bg",
          segments: [
            {
              sourceText: "Hello",
              translatedText: "Здравей!",
              startSeconds: 0,
              endSeconds: 2,
            },
          ],
        },
        translationModel: "translategemma:4b",
        translationSeconds: 1,
      };
    },
  };
  const stages: string[] = [];
  dependencies.onStage = (stage) => stages.push(stage);
  const first = join(f.directory, "first.srt");
  const second = join(f.directory, "second.srt");
  const uncached = join(f.directory, "uncached.srt");
  await generateSubtitles(
    f.video,
    { outputPath: first, cache: true },
    undefined,
    dependencies,
  );
  await generateSubtitles(
    f.video,
    { outputPath: second, cache: true },
    undefined,
    dependencies,
  );
  assert.equal(await readFile(second, "utf8"), await readFile(first, "utf8"));
  assert.equal(translations, 1);
  assert.ok(stages.includes("cache-hit"));
  await generateSubtitles(
    f.video,
    { outputPath: uncached },
    undefined,
    dependencies,
  );
  assert.equal(translations, 2);
  assert.equal(cacheCreated, 2);
});
