import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { reviewSubtitles } from "../src/cli/review.js";
import { translationQualityWarnings } from "../src/subtitles/quality.js";

test("review reports invalid edits, retries, and warns about unreadable cues", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "video-translator-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "тест.srt");
  await writeFile(path, Buffer.from([0xff]));
  const messages: string[] = [];
  let attempts = 0;
  await reviewSubtitles("video.mp4", path, undefined, {
    inspect: async () => ({ durationSeconds: 3 }),
    report: (message) => messages.push(message),
    ask: async () => {
      attempts++;
      if (attempts === 2) {
        await writeFile(path, "invalid");
      }
      if (attempts === 3) {
        await writeFile(
          path,
          "1\n00:00:00,000 --> 00:00:00,500\nМного бърз текст.\n\n",
        );
      }
      return "";
    },
  });
  assert.equal(attempts, 3);
  assert.match(messages.join("\n"), /Subtitle validation failed/);
  assert.match(messages.join("\n"), /valid UTF-8/);
  assert.match(messages.join("\n"), /outside 1–7 seconds/);
  assert.match(messages.join("\n"), /characters per second/);
});

test("review accepts edited spacing and extended layout with warnings", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "video-translator-review-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "edited.srt");
  const edited = `1\n00:00:00,000 --> 00:00:03,000\n  ${"а".repeat(43)}  \nВтори ред\nТрети ред\n\n`;
  await writeFile(path, edited);
  const messages: string[] = [];
  let attempts = 0;
  await reviewSubtitles("video.mp4", path, undefined, {
    inspect: async () => ({ durationSeconds: 3 }),
    report: (message) => messages.push(message),
    ask: async () => {
      assert.equal(++attempts, 1, "valid edits must not prompt again");
      return "";
    },
  });
  assert.equal(await readFile(path, "utf8"), edited);
  assert.match(messages.join("\n"), /Cue 1 has 3 lines/);
  assert.match(messages.join("\n"), /line 1 has 43 characters/);
  assert.doesNotMatch(messages.join("\n"), /validation failed/);
});

test("review cancellation is surfaced without rendering", async () => {
  await assert.rejects(
    reviewSubtitles("video.mp4", "file.srt", undefined, {
      inspect: async () => ({ durationSeconds: 3 }),
      report: () => {},
      ask: async () => "q",
    }),
    { name: "AbortError" },
  );
});

test("review exits if standard input closes", () => {
  const source = `
    import { reviewSubtitles } from "./src/cli/review.ts";
    await reviewSubtitles("video", "subtitle.srt", undefined, {
      inspect: async () => ({ durationSeconds: 3 })
    });
  `;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "-e", source],
    {
      input: "",
      encoding: "utf8",
      timeout: 5000,
    },
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /input closed/i);
});

test("flags possibly untranslated Latin output without claiming it is incorrect", () => {
  const warnings = translationQualityWarnings({
    sourceLanguage: "en",
    targetLanguage: "bg",
    segments: [
      {
        sourceText: "Hello",
        translatedText: "Hello",
        startSeconds: 0,
        endSeconds: 1,
      },
      {
        sourceText: "Name",
        translatedText: "Иван",
        startSeconds: 1,
        endSeconds: 2,
      },
      {
        sourceText: "One",
        translatedText: "123",
        startSeconds: 2,
        endSeconds: 3,
      },
    ],
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /may need translation review/);
});
