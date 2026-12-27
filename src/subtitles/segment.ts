import type { TranslatedTranscript } from "../translation/types.js";
import {
  characterCount,
  hasInvalidSubtitleCharacters,
  MAX_SUBTITLE_LINE_LENGTH,
  MAX_SUBTITLE_LINES,
  subtitleDurationMilliseconds,
  validateCues,
} from "./srt.js";
import type { SubtitleCue, SubtitleSegmentation } from "./types.js";

const targetDurationMs = 7_000;
const maxSegmentLength = 10_000;
const maxAdjacentGapMs = 500;
const maxGroupedDurationMs = 30_000;
const abbreviations = new Set([
  "бр.",
  "гр.",
  "др.",
  "напр.",
  "проф.",
  "стр.",
  "тел.",
  "ул.",
  "etc.",
  "mr.",
  "mrs.",
  "ms.",
  "dr.",
  "prof.",
]);

function breakPenalty(word: string): number {
  const ending = word.replace(/["'»“”’)\]}]+$/u, "").toLowerCase();
  if (/(?:\.{2,}|…)[!?]*$/u.test(ending) || /[!?]+$/u.test(ending)) {
    return 0;
  }
  if (ending.endsWith(".")) {
    if (
      abbreviations.has(ending) ||
      /^(?:\p{L}\.)+$/u.test(ending) ||
      /^\d+(?:[.,]\d+)*\.$/u.test(ending)
    ) {
      return 2;
    }
    return 0;
  }
  if (/[,;:]$/u.test(ending)) return 0.2;
  return 1.25;
}

function milliseconds(seconds: number): number {
  const value = Math.round(seconds * 1_000);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Invalid subtitle timestamp");
  }
  return value;
}

function tokenize(text: string): string[] {
  if (text.length > maxSegmentLength)
    throw new Error("Subtitle text exceeds the segment length limit");
  if (hasInvalidSubtitleCharacters(text))
    throw new Error(
      "Subtitle text contains control characters or invalid Unicode",
    );
  const words = text.trim().split(/\s+/u);
  if (words.length === 1 && words[0] === "")
    throw new Error("Subtitle text is empty");
  const lengths = words.map(characterCount);
  if (lengths.some((length) => length > MAX_SUBTITLE_LINE_LENGTH)) {
    throw new Error(
      `A subtitle word exceeds ${MAX_SUBTITLE_LINE_LENGTH} characters`,
    );
  }
  return words;
}

function splitText(words: string[], durationMs: number): string[][] {
  const lengths = words.map(characterCount);
  const totalCharacters = lengths.reduce((sum, length) => sum + length, 0);
  const desiredCues = Math.min(
    words.length,
    Math.ceil(durationMs / targetDurationMs),
  );
  const targetCharacters = totalCharacters / desiredCues;
  const prefixLengths = [0];
  for (const length of lengths) {
    prefixLengths.push(prefixLengths[prefixLengths.length - 1]! + length);
  }
  const textLength = (start: number, end: number): number =>
    prefixLengths[end]! - prefixLengths[start]! + end - start - 1;
  const costs = Array<number>(words.length + 1).fill(Infinity);
  const partitions: Array<{ end: number; lineBreak: number } | undefined> =
    Array(words.length);
  costs[words.length] = 0;
  for (let start = words.length - 1; start >= 0; start--) {
    for (let end = start + 1; end <= words.length; end++) {
      const length = textLength(start, end);
      if (
        length >
        MAX_SUBTITLE_LINE_LENGTH * MAX_SUBTITLE_LINES + MAX_SUBTITLE_LINES - 1
      ) {
        break;
      }
      let lineBreak = end;
      let lineCost = 0;
      if (length > MAX_SUBTITLE_LINE_LENGTH) {
        lineCost = Infinity;
        for (let split = start + 1; split < end; split++) {
          const first = textLength(start, split);
          const second = textLength(split, end);
          if (
            first > MAX_SUBTITLE_LINE_LENGTH ||
            second > MAX_SUBTITLE_LINE_LENGTH
          ) {
            continue;
          }
          const candidate =
            Math.abs(first - second) / (first + second) +
            0.4 * breakPenalty(words[split - 1]!);
          if (candidate < lineCost) {
            lineCost = candidate;
            lineBreak = split;
          }
        }
        if (!Number.isFinite(lineCost)) continue;
      }
      const characters = prefixLengths[end]! - prefixLengths[start]!;
      const imbalance = (characters - targetCharacters) / targetCharacters;
      const punctuationCost =
        end === words.length ? 0 : breakPenalty(words[end - 1]!);
      const cost =
        imbalance ** 2 + punctuationCost + 0.1 * lineCost + costs[end]!;
      if (cost < costs[start]!) {
        costs[start] = cost;
        partitions[start] = { end, lineBreak };
      }
    }
  }
  const groups: string[][] = [];
  for (let start = 0; start < words.length;) {
    const partition = partitions[start];
    if (!partition) throw new Error("Could not split subtitle text");
    const lines = [words.slice(start, partition.lineBreak).join(" ")];
    if (partition.lineBreak < partition.end) {
      lines.push(words.slice(partition.lineBreak, partition.end).join(" "));
    }
    groups.push(lines);
    start = partition.end;
  }
  return groups;
}

export function segmentSubtitles(
  transcript: TranslatedTranscript,
  durationSeconds: number,
): SubtitleSegmentation {
  const durationMs = subtitleDurationMilliseconds(durationSeconds);
  if (
    typeof transcript !== "object" ||
    transcript === null ||
    transcript.sourceLanguage !== "en" ||
    transcript.targetLanguage !== "bg" ||
    !Array.isArray(transcript.segments) ||
    transcript.segments.length === 0
  ) {
    throw new Error("No valid English-to-Bulgarian translated segments");
  }
  const starts = transcript.segments.map((segment) => {
    if (
      typeof segment !== "object" ||
      segment === null ||
      typeof segment.startSeconds !== "number" ||
      !Number.isFinite(segment.startSeconds) ||
      segment.startSeconds < 0 ||
      typeof segment.translatedText !== "string" ||
      (segment.endSeconds !== null &&
        (typeof segment.endSeconds !== "number" ||
          !Number.isFinite(segment.endSeconds) ||
          segment.endSeconds <= segment.startSeconds))
    ) {
      throw new Error("Invalid translated segment");
    }
    return milliseconds(segment.startSeconds);
  });
  const warnings: string[] = [];
  const segments: Array<{
    index: number;
    start: number;
    end: number;
    words: string[];
  }> = [];
  for (const [index, segment] of transcript.segments.entries()) {
    const start = starts[index]!;
    const nextStart = starts[index + 1] ?? durationMs;
    if (start >= durationMs || nextStart <= start || nextStart > durationMs) {
      throw new Error(
        `Invalid or out-of-order start time at segment ${index + 1}`,
      );
    }
    let end =
      segment.endSeconds === null
        ? nextStart
        : milliseconds(segment.endSeconds);
    if (segment.endSeconds === null) {
      warnings.push(
        `Segment ${index + 1} has no end time; its end was estimated.`,
      );
    }
    if (end > nextStart) {
      end = nextStart;
      warnings.push(
        `Segment ${index + 1} exceeded the next boundary and was trimmed.`,
      );
    }
    if (end <= start)
      throw new Error(`Invalid end time at segment ${index + 1}`);
    segments.push({
      index,
      start,
      end,
      words: tokenize(segment.translatedText),
    });
  }
  const blocks: Array<typeof segments> = [];
  let block: typeof segments = [];
  let blockLength = 0;
  for (const segment of segments) {
    const previous = block.at(-1);
    const length = segment.words.join(" ").length;
    if (
      previous &&
      (segment.start - previous.end > maxAdjacentGapMs ||
        segment.end - block[0]!.start > maxGroupedDurationMs ||
        blockLength + 1 + length > maxSegmentLength)
    ) {
      blocks.push(block);
      block = [];
      blockLength = 0;
    }
    blockLength += (block.length > 0 ? 1 : 0) + length;
    block.push(segment);
  }
  if (block.length > 0) blocks.push(block);

  const cues: SubtitleCue[] = [];
  for (const block of blocks) {
    const words: Array<{
      text: string;
      start: number;
      end: number;
      segment: number;
    }> = [];
    for (const segment of block) {
      const weights = segment.words.map(characterCount);
      const total = weights.reduce((sum, weight) => sum + weight, 0);
      let accumulated = 0;
      for (const [index, text] of segment.words.entries()) {
        const start =
          segment.start +
          Math.round(((segment.end - segment.start) * accumulated) / total);
        accumulated += weights[index]!;
        const end =
          segment.start +
          Math.round(((segment.end - segment.start) * accumulated) / total);
        words.push({ text, start, end, segment: segment.index });
      }
    }
    const blockStart = block[0]!.start;
    const blockEnd = block[block.length - 1]!.end;
    const groups = splitText(
      words.map((word) => word.text),
      blockEnd - blockStart,
    );
    if (groups.length > blockEnd - blockStart) {
      throw new Error(
        `Segment ${block[0]!.index + 1} is too short to split into subtitle cues`,
      );
    }
    const splitSegments = new Set<number>();
    let offset = 0;
    let previousEnd = blockStart;
    for (const [groupIndex, lines] of groups.entries()) {
      const wordCount = lines.reduce(
        (sum, line) => sum + line.split(" ").length,
        0,
      );
      const first = words[offset]!;
      const last = words[offset + wordCount - 1]!;
      if (offset > 0 && words[offset - 1]!.segment === first.segment) {
        splitSegments.add(first.segment);
      }
      offset += wordCount;
      const cueStart = Math.max(previousEnd, first.start);
      const remaining = groups.length - groupIndex - 1;
      const cueEnd = Math.min(
        Math.max(cueStart + 1, last.end),
        blockEnd - remaining,
      );
      if (cueEnd <= cueStart) {
        throw new Error(
          `Segment ${first.segment + 1} is too short to split into subtitle cues`,
        );
      }
      cues.push({ startMs: cueStart, endMs: cueEnd, lines });
      const cueNumber = cues.length;
      const displayMs = cueEnd - cueStart;
      if (displayMs < 1_000 || displayMs > targetDurationMs) {
        warnings.push(
          `Cue ${cueNumber} has a display duration outside 1–7 seconds.`,
        );
      }
      const characters = lines.reduce(
        (sum, line) => sum + characterCount(line),
        0,
      );
      if ((characters * 1_000) / displayMs > 20) {
        warnings.push(`Cue ${cueNumber} exceeds 20 characters per second.`);
      }
      previousEnd = cueEnd;
    }
    for (const index of splitSegments) {
      warnings.push(`Segment ${index + 1} was split using estimated timings.`);
    }
  }
  validateCues(cues, durationMs);
  return { cues, warnings };
}
