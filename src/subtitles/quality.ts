import type { TranslatedTranscript } from "../translation/types.js";
import {
  characterCount,
  MAX_SUBTITLE_LINE_LENGTH,
  MAX_SUBTITLE_LINES,
} from "./srt.js";
import type { SubtitleCue } from "./types.js";

export function cueLayoutWarnings(
  cue: SubtitleCue,
  cueNumber: number,
): string[] {
  const warnings: string[] = [];
  if (cue.lines.length > MAX_SUBTITLE_LINES) {
    warnings.push(
      `Cue ${cueNumber} has ${cue.lines.length} lines; ${MAX_SUBTITLE_LINES} or fewer are recommended.`,
    );
  }
  for (const [index, line] of cue.lines.entries()) {
    const length = characterCount(line.trim());
    if (length > MAX_SUBTITLE_LINE_LENGTH) {
      warnings.push(
        `Cue ${cueNumber}, line ${index + 1} has ${length} characters; ${MAX_SUBTITLE_LINE_LENGTH} or fewer are recommended.`,
      );
    }
  }
  return warnings;
}

export function cueReadabilityWarnings(
  cue: SubtitleCue,
  cueNumber: number,
): string[] {
  const warnings = cueLayoutWarnings(cue, cueNumber);
  const displayMs = cue.endMs - cue.startMs;
  if (displayMs < 1_000 || displayMs > 7_000) {
    warnings.push(
      `Cue ${cueNumber} has a display duration outside 1–7 seconds.`,
    );
  }
  const characters = cue.lines.reduce(
    (sum, line) => sum + characterCount(line.trim()),
    0,
  );
  if ((characters * 1_000) / displayMs > 20) {
    warnings.push(`Cue ${cueNumber} exceeds 20 characters per second.`);
  }
  return warnings;
}

export function translationQualityWarnings(
  transcript: TranslatedTranscript,
): string[] {
  const warnings: string[] = [];
  for (const [index, segment] of transcript.segments.entries()) {
    const translated = segment.translatedText.trim();
    if (
      /[A-Za-z]{2}/u.test(translated) &&
      !/\p{Script=Cyrillic}/u.test(translated)
    ) {
      warnings.push(
        `Segment ${index + 1} has no Cyrillic text and may need translation review.`,
      );
    }
  }
  return warnings;
}
