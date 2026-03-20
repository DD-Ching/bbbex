export interface LiveRewindConfig {
  enabled: boolean;
  rewindWindowMs: number;
  chunkDurationMs: number;
  minBufferBeforeSeekMs: number;
  playbackRates: number[];
}
