export interface TranscriptSegment {
  startSeconds: number;
  endSeconds: number | null;
  text: string;
}

export interface Transcript {
  text: string;
  segments: TranscriptSegment[];
}

export interface TranscriptionProvider {
  transcribe(audio: Float32Array, signal?: AbortSignal): Promise<Transcript>;
  dispose(): Promise<void>;
}
