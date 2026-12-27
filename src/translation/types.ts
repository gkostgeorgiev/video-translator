import type { Transcript } from "../transcription/types.js";

export interface TranslatedSegment {
  startSeconds: number;
  endSeconds: number | null;
  sourceText: string;
  translatedText: string;
}

export interface TranslatedTranscript {
  sourceLanguage: "en";
  targetLanguage: "bg";
  segments: TranslatedSegment[];
}

export interface TranslationProvider {
  checkAvailability(signal?: AbortSignal): Promise<void>;
  translate(
    transcript: Transcript,
    signal?: AbortSignal,
  ): Promise<TranslatedTranscript>;
}
