import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { generateSubtitles } from "../src/subtitles/generate.js";
import { segmentSubtitles } from "../src/subtitles/segment.js";
import { formatSrt, parseSrt, validateSrt } from "../src/subtitles/srt.js";
import type { TranslatedTranscript } from "../src/translation/types.js";
import type { TranslationBenchmark } from "../src/translation/benchmark.js";

function translated(
  segments: TranslatedTranscript["segments"],
): TranslatedTranscript {
  return { sourceLanguage: "en", targetLanguage: "bg", segments };
}

function segment(
  text: string,
  startSeconds = 0,
  endSeconds: number | null = 2,
) {
  return {
    startSeconds,
    endSeconds,
    sourceText: "English",
    translatedText: text,
  };
}

test("splits long Bulgarian text into readable cues with estimated, bounded timings", () => {
  const text =
    "Това е дълъг пример за български субтитри, които трябва да се разделят правилно и да запазят всички думи от изречението.";
  const result = segmentSubtitles(translated([segment(text, 0, 15)]), 15);
  assert.ok(result.cues.length > 1);
  assert.equal(result.cues[0]?.startMs, 0);
  assert.equal(result.cues.at(-1)?.endMs, 15_000);
  assert.equal(result.cues.flatMap((cue) => cue.lines).join(" "), text);
  for (const [index, cue] of result.cues.entries()) {
    assert.ok(cue.lines.length <= 2);
    assert.ok(cue.lines.every((line) => Array.from(line).length <= 42));
    assert.ok(cue.endMs > cue.startMs);
    if (index > 0) assert.equal(cue.startMs, result.cues[index - 1]?.endMs);
  }
  assert.match(result.warnings.join("\n"), /estimated timings/);
  validateSrt(formatSrt(result.cues, 15_000), 15_000);
});

test("estimates missing ends, trims overlaps, and warns about reading speed", () => {
  const result = segmentSubtitles(
    translated([
      segment("Първи текст", 0, 2),
      segment("Втори текст с твърде много думи за кратко време", 1, null),
    ]),
    1.5,
  );
  assert.equal(result.cues[0]?.startMs, 0);
  assert.equal(result.cues.at(-1)?.endMs, 1_500);
  assert.equal(
    result.cues.flatMap((cue) => cue.lines).join(" "),
    "Първи текст Втори текст с твърде много думи за кратко време",
  );
  assert.match(result.warnings.join("\n"), /trimmed/);
  assert.match(result.warnings.join("\n"), /no end time/);
  assert.match(result.warnings.join("\n"), /20 characters per second/);
});

test("joins adjacent speech segments instead of forcing a mid-sentence cue break", () => {
  const result = segmentSubtitles(
    translated([
      segment("Това е началото на", 0, 2),
      segment("цялото изречение.", 2.1, 4),
    ]),
    4,
  );
  assert.equal(result.cues.length, 1);
  assert.equal(
    result.cues[0]?.lines.join(" "),
    "Това е началото на цялото изречение.",
  );
  assert.equal(result.cues[0]?.startMs, 0);
  assert.equal(result.cues[0]?.endMs, 4_000);
});

test("joins gaps up to 500 ms but preserves longer pauses", () => {
  for (const [nextStart, count] of [
    [2.5, 1],
    [2.501, 2],
  ] as const) {
    const result = segmentSubtitles(
      translated([
        segment("Първа част", 0, 2),
        segment("втора част", nextStart, 4.5),
      ]),
      4.5,
    );
    assert.equal(result.cues.length, count);
    if (count === 2) {
      assert.equal(result.cues[0]?.endMs, 2_000);
      assert.equal(result.cues[1]?.startMs, 2_501);
    }
  }
});

test("keeps punctuation splits anchored to their original segment timing", () => {
  const result = segmentSubtitles(
    translated([
      segment("Първото изречение е готово. След това", 0, 4),
      segment("продължаваме с по-подробно обяснение на тази история.", 4, 14),
    ]),
    14,
  );
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues[0]?.lines.join(" "), "Първото изречение е готово.");
  assert.ok(result.cues[0]!.endMs < 4_000);
  assert.equal(result.cues[1]?.startMs, result.cues[0]?.endMs);
  assert.equal(result.cues[1]?.endMs, 14_000);
});

test("never rounds an estimated end past the media duration", () => {
  const result = segmentSubtitles(
    translated([segment("Текст", 0, null)]),
    1.0006,
  );
  assert.equal(result.cues[0]?.endMs, 1_000);
});

test("balances split cues instead of leaving a short last word", () => {
  const text =
    "Здравейте, аз се казвам Алекс. Днес тестваме местен софтуер за създаване на субтитри. Той създава български";
  const result = segmentSubtitles(translated([segment(text, 0, 7.68)]), 7.68);
  assert.equal(result.cues.length, 2);
  assert.equal(result.cues.flatMap((cue) => cue.lines).join(" "), text);
  assert.ok(result.cues.every((cue) => cue.endMs - cue.startMs >= 1_000));
});

test("prefers sentence, comma and ellipsis boundaries between cues", () => {
  for (const [first, second] of [
    ["Това е първото изречение.", "А това е второто изречение с повече думи."],
    [
      "Разбирам тази идея,",
      "защото тя позволява лесно сравнение на отделните резултати.",
    ],
    [
      "Понякога трябва да помислим...",
      "преди да изберем най-доброто решение за нас.",
    ],
    [
      "Това беше само началото…",
      "След това всичко започна постепенно да се променя.",
    ],
    [
      "Тя възкликна: „Наистина ли?“",
      "След това спокойно обясни какво има предвид.",
    ],
  ]) {
    const text = `${first} ${second}`;
    const result = segmentSubtitles(translated([segment(text, 0, 12)]), 12);
    assert.equal(result.cues.length, 2);
    assert.equal(result.cues[0]?.lines.join(" "), first);
    assert.equal(result.cues[1]?.lines.join(" "), second);
    assert.equal(result.cues[0]?.startMs, 0);
    assert.equal(result.cues[0]?.endMs, result.cues[1]?.startMs);
    assert.equal(result.cues[1]?.endMs, 12_000);
    validateSrt(formatSrt(result.cues, 12_000), 12_000);
  }
});

test("does not create a tiny cue just to break at punctuation", () => {
  const text =
    "Да, това обаче е достатъчно дълго обяснение за да се раздели на няколко по-четими части.";
  const result = segmentSubtitles(translated([segment(text, 0, 12)]), 12);
  assert.notEqual(result.cues[0]?.lines.join(" "), "Да,");
  assert.equal(result.cues.flatMap((cue) => cue.lines).join(" "), text);
});

test("prefers a natural line break within a cue", () => {
  const text = "Когато всичко е готово, можем да започнем спокойно.";
  const result = segmentSubtitles(translated([segment(text, 0, 5)]), 5);
  assert.equal(result.cues.length, 1);
  assert.deepEqual(result.cues[0]?.lines, [
    "Когато всичко е готово,",
    "можем да започнем спокойно.",
  ]);
});

test("avoids breaking after an abbreviation or inside a decimal", () => {
  const text =
    "Тази среща се проведе през 2026 г. и резултатът беше точно 3.14 за всеки участник.";
  const result = segmentSubtitles(translated([segment(text, 0, 12)]), 12);
  assert.equal(result.cues.flatMap((cue) => cue.lines).join(" "), text);
  const breaks = result.cues
    .flatMap((cue) => cue.lines.slice(0, -1))
    .concat(result.cues.slice(0, -1).map((cue) => cue.lines.at(-1)!));
  assert.ok(breaks.every((line) => !line.endsWith("г.")));
  assert.ok(
    result.cues
      .flatMap((cue) => cue.lines)
      .some((line) => line.includes("3.14")),
  );
});

test("rejects malformed, impossible or unsplittable translated segments", () => {
  assert.equal(
    segmentSubtitles(translated([segment("😀".repeat(42))]), 2).cues[0]
      ?.lines[0],
    "😀".repeat(42),
  );
  assert.equal(
    segmentSubtitles(translated([segment(`a${" ".repeat(9_999)}`)]), 2).cues
      .length,
    1,
  );
  assert.throws(() => segmentSubtitles(translated([]), 10), /No valid/);
  assert.throws(
    () => segmentSubtitles(translated([segment("текст")]), 0),
    /duration/,
  );
  assert.throws(
    () => segmentSubtitles(translated([segment("текст", 2, 1)]), 3),
    /Invalid translated segment/,
  );
  assert.throws(
    () =>
      segmentSubtitles(
        translated([segment("едно", 0, 1), segment("две", 0, 1)]),
        2,
      ),
    /out-of-order/,
  );
  assert.throws(
    () => segmentSubtitles(translated([segment("а".repeat(43))]), 2),
    /word exceeds 42/,
  );
  assert.throws(
    () => segmentSubtitles(translated([segment("лош\u0000текст")]), 2),
    /control characters/,
  );
  assert.throws(
    () => segmentSubtitles(translated([segment("лош\ud800текст")]), 2),
    /invalid Unicode/,
  );
  assert.throws(
    () => segmentSubtitles(translated([segment("a ".repeat(5_001))]), 2),
    /segment length limit/,
  );
  assert.throws(
    () =>
      segmentSubtitles(
        translated([
          segment(
            `${"a".repeat(42)} ${"b".repeat(42)} ${"c".repeat(42)}`,
            0,
            0.001,
          ),
        ]),
        1,
      ),
    /too short/,
  );
});

test("writes and validates SRT timestamps, Unicode text and cue numbering", () => {
  const srt = formatSrt(
    [
      { startMs: 123, endMs: 2_500, lines: ["Здравей, свят!"] },
      {
        startMs: 3_600_000,
        endMs: 3_600_001,
        lines: ["Български", "субтитри"],
      },
    ],
    3_600_001,
  );
  assert.equal(
    srt,
    "1\n00:00:00,123 --> 00:00:02,500\nЗдравей, свят!\n\n2\n01:00:00,000 --> 01:00:00,001\nБългарски\nсубтитри\n\n",
  );
  validateSrt(srt, 3_600_001);
  validateSrt(srt.replace(/\n/gu, "\r\n"), 3_600_001);
});

test("rejects invalid SRT numbering, timing, layout, controls and out-of-bounds cues", () => {
  const invalid = [
    "",
    "2\n00:00:00,000 --> 00:00:01,000\nТекст\n",
    "1\n00:00:61,000 --> 00:01:02,000\nТекст\n",
    "1\n00:00:00,000 --> 00:00:00,000\nТекст\n",
    "1\n00:00:00,000 --> 00:00:02,001\nТекст\n",
    `1\n00:00:00,000 --> 00:00:01,000\n${"а".repeat(43)}\n`,
    "1\n00:00:00,000 --> 00:00:01,000\nЕдно\nДве\nТри\n",
    "1\n00:00:00,000 --> 00:00:01,000\nТекст \n",
    "1\n00:00:00,000 --> 00:00:01,000\nлош\u0000текст\n",
    "1\n00:00:00,000 --> 00:00:01,000\nЕдно\n\n2\n00:00:00,500 --> 00:00:01,500\nДве\n",
  ];
  for (const srt of invalid) assert.throws(() => validateSrt(srt, 2_000));
});

test("edited SRT layout is optional without relaxing timing or text safety", () => {
  const edited = `1\n00:00:00,000 --> 00:00:01,000\n ${"а".repeat(43)} \nВтори\nТрети\n`;
  assert.throws(() => parseSrt(edited, 2_000));
  assert.deepEqual(
    parseSrt(edited, 2_000, { allowExtendedLayout: true })[0]?.lines,
    [` ${"а".repeat(43)} `, "Втори", "Трети"],
  );
  const options = { allowExtendedLayout: true };
  for (const invalid of [
    "2\n00:00:00,000 --> 00:00:01,000\nText\n",
    "1\n00:00:61,000 --> 00:01:02,000\nText\n",
    "1\n00:00:00,000 --> 00:00:02,001\nText\n",
    "1\n00:00:00,000 --> 00:00:01,000\n \t \n",
    "1\n00:00:00,000 --> 00:00:01,000\nBad\u0000text\n",
    "1\n00:00:00,000 --> 00:00:01,000\nFirst\n\n2\n00:00:00,500 --> 00:00:01,500\nSecond\n",
  ]) {
    assert.throws(() => parseSrt(invalid, 2_000, options));
  }
});

async function directory(t: TestContext): Promise<string> {
  const path = await mkdtemp(
    join(tmpdir(), "video-translator-subtitles-test-"),
  );
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

function benchmark(): TranslationBenchmark {
  const translation = translated([segment("Здравей, свят!", 0, null)]);
  return {
    translation,
    translationModel: "translategemma:4b",
    translationSeconds: 1,
    transcription: {
      model: "whisper",
      revision: "test",
      device: "cpu",
      dtype: "q8",
      audioDurationSeconds: 3,
      mediaDurationSeconds: 2,
      modelLoadSeconds: 1,
      inferenceSeconds: 1,
      realTimeFactor: 0.5,
      peakProcessRssMiB: 1,
      transcript: {
        text: "Hello",
        segments: [{ text: "Hello", startSeconds: 0, endSeconds: null }],
      },
    },
  };
}

test("generates UTF-8 SRT beside a Cyrillic source without changing it", async (t) => {
  const dir = await directory(t);
  const video = join(dir, "пример с интервали.mp4");
  await writeFile(video, "original");
  const output = join(dir, "пример с интервали.bg.srt");
  const result = await generateSubtitles(video, {}, undefined, {
    async translate(path) {
      assert.equal(path, video);
      return benchmark();
    },
  });
  assert.equal(result.outputPath, output);
  assert.equal(result.cueCount, 1);
  assert.match(result.warnings.join("\n"), /no end time/);
  const srt = await readFile(output, "utf8");
  assert.match(srt, /00:00:02,000/);
  assert.match(srt, /Здравей, свят!/);
  validateSrt(srt, 2_000);
  assert.equal(await readFile(video, "utf8"), "original");
  assert.deepEqual(
    (await readdir(dir)).sort(),
    ["пример с интервали.bg.srt", "пример с интервали.mp4"].sort(),
  );
});

test("warns when a translated segment may still be English", async (t) => {
  const dir = await directory(t);
  const result = await generateSubtitles(
    join(dir, "source.mp4"),
    {},
    undefined,
    {
      async translate() {
        const value = benchmark();
        value.translation.segments[0]!.translatedText = "Hello friend";
        return value;
      },
    },
  );
  assert.match(result.warnings.join("\n"), /may need translation review/);
});

test("never overwrites existing output, including a file created during translation", async (t) => {
  const dir = await directory(t);
  const output = join(dir, "output.srt");
  let called = false;
  await writeFile(output, "keep me");
  await assert.rejects(
    generateSubtitles(
      join(dir, "source.mp4"),
      { outputPath: output },
      undefined,
      {
        async translate() {
          called = true;
          return benchmark();
        },
      },
    ),
    /already exists/,
  );
  assert.equal(called, false);
  assert.equal(await readFile(output, "utf8"), "keep me");
  await rm(output);
  await assert.rejects(
    generateSubtitles(
      join(dir, "source.mp4"),
      { outputPath: output },
      undefined,
      {
        async translate() {
          await writeFile(output, "created by another process");
          return benchmark();
        },
      },
    ),
    /already exists/,
  );
  assert.equal(await readFile(output, "utf8"), "created by another process");
  assert.deepEqual(await readdir(dir), ["output.srt"]);
});

test("does not publish output after cancellation or invalid translation", async (t) => {
  const dir = await directory(t);
  const output = join(dir, "output.srt");
  const controller = new AbortController();
  await assert.rejects(
    generateSubtitles(
      join(dir, "source.mp4"),
      { outputPath: output },
      controller.signal,
      {
        async translate() {
          controller.abort();
          return benchmark();
        },
      },
    ),
    { name: "AbortError" },
  );
  await assert.rejects(
    generateSubtitles(
      join(dir, "source.mp4"),
      { outputPath: output },
      undefined,
      {
        async translate() {
          const result = benchmark();
          result.translation.segments = [];
          return result;
        },
      },
    ),
    /No valid/,
  );
  await assert.rejects(
    generateSubtitles(
      join(dir, "source.mp4"),
      { outputPath: output },
      undefined,
      {
        async translate() {
          const result = benchmark();
          result.transcription.audioDurationSeconds = Infinity;
          return result;
        },
      },
    ),
    /duration/,
  );
  assert.deepEqual(await readdir(dir), []);
});

test("subtitle CLI documents usage and rejects invalid model or output options", () => {
  const script = fileURLToPath(
    new URL("../src/cli/generate-subtitles.ts", import.meta.url),
  );
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
      encoding: "utf8",
    });
  const help = run("--help");
  assert.equal(help.status, 0);
  assert.match(help.stdout, /subtitles:generate/);
  for (const args of [
    ["clip.mp4", "--model", "unknown"],
    ["clip.mp4", "--output"],
    ["clip.mp4", "--output", "a.srt", "--output", "b.srt"],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Usage:/);
  }
});
