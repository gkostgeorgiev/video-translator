export interface AudioStream {
  index: number;
  codec: string;
  sampleRate: number;
  channels: number;
}

export interface MediaMetadata {
  durationSeconds: number;
  video: {
    index: number;
    codec: string;
    width: number;
    height: number;
    frameRate: number;
  };
  audioStreams: AudioStream[];
}
