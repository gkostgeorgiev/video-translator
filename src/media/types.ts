export interface AudioStream {
  index: number;
  codec: string;
  sampleRate: number;
  channels: number;
}

export interface MediaMetadata {
  durationSeconds: number;
  formatName?: string;
  video: {
    index: number;
    codec: string;
    width: number;
    height: number;
    frameRate: number;
    sampleAspectRatio?: number;
    rotationDegrees?: number;
    displayMatrix?: string;
  };
  audioStreams: AudioStream[];
}
