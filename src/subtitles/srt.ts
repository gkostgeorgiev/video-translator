import type { SubtitleCue } from "./types.js";

export const MAX_SUBTITLE_LINE_LENGTH = 42;
export const MAX_SUBTITLE_LINES = 2;

type SubtitleValidationOptions = { allowExtendedLayout?: boolean };

export function characterCount(text: string): number {
  return Array.from(text).length;
}

export function subtitleDurationMilliseconds(durationSeconds: number): number {
  const durationMs = Math.floor(durationSeconds * 1_000);
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error("Subtitle duration must be positive and finite");
  }
  return durationMs;
}

export function hasInvalidSubtitleCharacters(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (
      (code < 32 && code !== 9 && code !== 10 && code !== 13) ||
      (code >= 127 && code <= 159) ||
      (code >= 0xd800 && code <= 0xdfff)
    ) {
      return true;
    }
  }
  return false;
}

export function validateCues(
  cues: readonly SubtitleCue[],
  durationMs: number,
  options: SubtitleValidationOptions = {},
): void {
  if (!Number.isSafeInteger(durationMs) || durationMs <= 0) {
    throw new Error(
      "Subtitle duration must be a positive number of milliseconds",
    );
  }
  if (!Array.isArray(cues) || cues.length === 0) {
    throw new Error("No subtitle cues to write");
  }
  let previousEnd = 0;
  for (const [index, cue] of cues.entries()) {
    if (
      typeof cue !== "object" ||
      cue === null ||
      !Number.isSafeInteger(cue.startMs) ||
      !Number.isSafeInteger(cue.endMs) ||
      cue.startMs < previousEnd ||
      cue.endMs <= cue.startMs ||
      cue.endMs > durationMs
    ) {
      throw new Error(
        `Invalid or overlapping subtitle timing at cue ${index + 1}`,
      );
    }
    const cueLabel = `Invalid subtitle text at cue ${index + 1}`;
    if (!Array.isArray(cue.lines) || cue.lines.length === 0) {
      throw new Error(`${cueLabel}: no text lines`);
    }
    if (!options.allowExtendedLayout && cue.lines.length > MAX_SUBTITLE_LINES) {
      throw new Error(`${cueLabel}: more than ${MAX_SUBTITLE_LINES} lines`);
    }
    for (const [lineIndex, line] of cue.lines.entries()) {
      const lineLabel = `${cueLabel}, line ${lineIndex + 1}`;
      if (typeof line !== "string" || line.trim() === "") {
        throw new Error(`${lineLabel}: text is empty`);
      }
      if (/[\r\n]/u.test(line) || hasInvalidSubtitleCharacters(line)) {
        throw new Error(`${lineLabel}: invalid control characters`);
      }
      if (!options.allowExtendedLayout && line !== line.trim()) {
        throw new Error(`${lineLabel}: leading or trailing whitespace`);
      }
      if (
        !options.allowExtendedLayout &&
        characterCount(line) > MAX_SUBTITLE_LINE_LENGTH
      ) {
        throw new Error(
          `${lineLabel}: exceeds ${MAX_SUBTITLE_LINE_LENGTH} characters`,
        );
      }
    }
    previousEnd = cue.endMs;
  }
}

function formatTime(milliseconds: number): string {
  const hours = Math.floor(milliseconds / 3_600_000);
  const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
  const seconds = Math.floor((milliseconds % 60_000) / 1_000);
  const fraction = milliseconds % 1_000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")},${String(fraction).padStart(3, "0")}`;
}

export function formatSrt(
  cues: readonly SubtitleCue[],
  durationMs: number,
): string {
  validateCues(cues, durationMs);
  return `${cues
    .map(
      (cue, index) =>
        `${index + 1}\n${formatTime(cue.startMs)} --> ${formatTime(cue.endMs)}\n${cue.lines.join("\n")}`,
    )
    .join("\n\n")}\n\n`;
}

function parseTime(value: string): number {
  const parts = /^(\d{2,}):([0-5]\d):([0-5]\d),(\d{3})$/u.exec(value);
  if (!parts) throw new Error("Invalid SRT timestamp");
  const milliseconds =
    Number(parts[1]) * 3_600_000 +
    Number(parts[2]) * 60_000 +
    Number(parts[3]) * 1_000 +
    Number(parts[4]);
  if (!Number.isSafeInteger(milliseconds))
    throw new Error("Invalid SRT timestamp");
  return milliseconds;
}

export function parseSrt(
  srt: string,
  durationMs: number,
  options: SubtitleValidationOptions = {},
): SubtitleCue[] {
  if (typeof srt !== "string") throw new Error("Invalid SRT content");
  const normalized = srt.replace(/\r\n/gu, "\n");
  if (normalized.includes("\r") || normalized.trim() === "") {
    throw new Error("Invalid SRT content");
  }
  const blocks = normalized.replace(/\n+$/u, "").split("\n\n");
  const cues = blocks.map((block, index): SubtitleCue => {
    const lines = block.split("\n");
    const number = lines.shift();
    const timestamp = lines.shift();
    if (number !== String(index + 1) || timestamp === undefined) {
      throw new Error(`Invalid SRT cue number or timing at cue ${index + 1}`);
    }
    const times = timestamp.split(" --> ");
    if (
      times.length !== 2 ||
      times[0] === undefined ||
      times[1] === undefined
    ) {
      throw new Error(`Invalid SRT timing at cue ${index + 1}`);
    }
    return {
      startMs: parseTime(times[0]),
      endMs: parseTime(times[1]),
      lines,
    };
  });
  validateCues(cues, durationMs, options);
  return cues;
}

export function validateSrt(srt: string, durationMs: number): void {
  parseSrt(srt, durationMs);
}
