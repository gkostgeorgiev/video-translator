export interface SubtitleCue {
  startMs: number;
  endMs: number;
  lines: string[];
}

export interface SubtitleSegmentation {
  cues: SubtitleCue[];
  warnings: string[];
}
