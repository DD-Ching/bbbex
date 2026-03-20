import { LiveRewindConfig } from './types';

const UPDATE_INTERVAL_MS = 250;
const SOURCE_SYNC_INTERVAL_MS = 1000;
const LIVE_EPSILON_MS = 750;
const PRUNE_PADDING_MS = 2000;
const SEEK_PADDING_MS = 250;
const DEFAULT_REMOTE_MEDIA_SELECTOR = '#remote-media';
const SOURCE_OPEN_TIMEOUT_MS = 12000;
const MAX_QUEUE_BYTES = 24 * 1024 * 1024;
const MAX_MEDIA_SOURCE_RESETS = 3;

type RecorderDataListener = (event: BlobEvent) => void;
type RecorderErrorListener = (event: Event) => void;

type SinkAwareAudioElement = HTMLAudioElement & {
  setSinkId?: (deviceId: string) => Promise<void>;
  sinkId?: string;
};

export type LiveRewindMode = 'live' | 'replaying' | 'catching-up';

export interface LiveRewindSnapshot {
  supported: boolean;
  availableBufferMs: number;
  rewindWindowMs: number;
  currentPositionMs: number;
  timelineEndMs: number;
  behindLiveMs: number;
  mode: LiveRewindMode;
  playbackRate: number;
  hasBufferedAudio: boolean;
}

interface AudioSourceEntry {
  element: HTMLAudioElement;
  stream: MediaStream;
  sourceNode: MediaStreamAudioSourceNode;
  gainNode: GainNode;
  onVolumeChange: () => void;
}

interface PendingChunk {
  data: ArrayBuffer;
  durationMs: number;
}

type SnapshotListener = (snapshot: LiveRewindSnapshot) => void;

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(Math.max(value, min), max);
};

const getSupportedMimeType = (): string | null => {
  if (typeof window.MediaRecorder === 'undefined' || typeof window.MediaSource === 'undefined') {
    return null;
  }

  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
  ];

  return candidates.find((type) => {
    return MediaRecorder.isTypeSupported(type) && MediaSource.isTypeSupported(type);
  }) ?? null;
};

const logControllerError = (message: string, error?: Error | Event): void => {
  // Keep the demo controller dependency-light so it can run in local harnesses
  // without pulling in the full BBB logger stack.
  const consoleRef = globalThis.console;

  if (consoleRef && typeof consoleRef.error === 'function') {
    consoleRef.error(`[LiveRewindController] ${message}`, error);
  }
};

class LiveRewindController {
  private readonly config: LiveRewindConfig;

  private readonly replayAudio: SinkAwareAudioElement;

  private readonly onSnapshot: SnapshotListener;

  private readonly sourceEntries = new Map<string, AudioSourceEntry>();

  private readonly mutedState = new WeakMap<HTMLAudioElement, boolean>();

  private readonly chunkQueue: PendingChunk[] = [];

  private readonly boundResumeAudioContext: () => void;

  private readonly boundHandleSourceOpen: () => void;

  private readonly boundHandleSourceUpdateEnd: () => void;

  private readonly boundHandleReplayEnded: () => void;

  private audioContext: AudioContext | null = null;

  private destinationNode: MediaStreamAudioDestinationNode | null = null;

  private recorder: MediaRecorder | null = null;

  private mediaSource: MediaSource | null = null;

  private sourceBuffer: SourceBuffer | null = null;

  private objectUrl: string | null = null;

  private mimeType: string | null = null;

  private supported = true;

  private playbackRate = 1;

  private mode: LiveRewindMode = 'live';

  private updateTimer: number | null = null;

  private sourceSyncTimer: number | null = null;

  private timelineEndMs = 0;

  private lastChunkPerfMs = 0;

  private pendingAppendDurationMs: number | null = null;

  private chunkReadChain: Promise<void> = Promise.resolve();

  private queuedBytes = 0;

  private sourceOpenTimeout: number | null = null;

  private mediaSourceResetCount = 0;

  private recorderDataListener: RecorderDataListener | null = null;

  private recorderErrorListener: RecorderErrorListener | null = null;

  constructor(
    config: LiveRewindConfig,
    replayAudio: HTMLAudioElement,
    onSnapshot: SnapshotListener,
  ) {
    this.config = config;
    this.replayAudio = replayAudio as SinkAwareAudioElement;
    this.onSnapshot = onSnapshot;

    this.boundResumeAudioContext = this.resumeAudioContext.bind(this);
    this.boundHandleSourceOpen = this.handleSourceOpen.bind(this);
    this.boundHandleSourceUpdateEnd = this.handleSourceUpdateEnd.bind(this);
    this.boundHandleReplayEnded = this.handleReplayEnded.bind(this);
  }

  start(): void {
    this.mimeType = getSupportedMimeType();
    this.supported = Boolean(this.mimeType && window.AudioContext);

    if (!this.supported || !this.mimeType) {
      this.emitSnapshot();
      return;
    }

    try {
      this.audioContext = new window.AudioContext();
      this.destinationNode = this.audioContext.createMediaStreamDestination();
      this.lastChunkPerfMs = performance.now();

      this.replayAudio.id = 'live-rewind-replay-audio';
      this.replayAudio.preload = 'auto';
      this.replayAudio.setAttribute('playsinline', 'true');
      this.replayAudio.hidden = true;
      this.replayAudio.addEventListener('ended', this.boundHandleReplayEnded);
    } catch (error) {
      this.failController('Failed to initialize audio context and replay element', error as Error);
      return;
    }

    if (!this.createMediaSourcePipeline()) {
      return;
    }

    this.updateTimer = window.setInterval(() => {
      this.handleTick();
    }, UPDATE_INTERVAL_MS);
    this.sourceSyncTimer = window.setInterval(() => {
      this.syncAudioSources();
    }, SOURCE_SYNC_INTERVAL_MS);

    window.addEventListener('pointerdown', this.boundResumeAudioContext, true);
    window.addEventListener('keydown', this.boundResumeAudioContext, true);

    this.syncAudioSources();
    this.startRecorder();
    this.emitSnapshot();
  }

  destroy(): void {
    window.removeEventListener('pointerdown', this.boundResumeAudioContext, true);
    window.removeEventListener('keydown', this.boundResumeAudioContext, true);

    if (this.updateTimer) {
      window.clearInterval(this.updateTimer);
      this.updateTimer = null;
    }

    if (this.sourceSyncTimer) {
      window.clearInterval(this.sourceSyncTimer);
      this.sourceSyncTimer = null;
    }

    this.restoreLiveAudio();

    this.replayAudio.pause();
    this.replayAudio.removeEventListener('ended', this.boundHandleReplayEnded);
    this.replayAudio.src = '';
    this.stopRecorder();
    this.releaseMediaSourcePipeline();
    this.clearChunkQueue();

    this.sourceEntries.forEach((_entry, key) => {
      this.disconnectSource(key);
    });

    if (this.audioContext) {
      this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }

    this.destinationNode = null;
    this.sourceBuffer = null;
    this.mediaSource = null;
  }

  setPlaybackRate(rate: number): void {
    this.playbackRate = rate;
    this.replayAudio.playbackRate = rate;

    if (this.mode !== 'live') {
      this.mode = this.getBehindLiveMs() > LIVE_EPSILON_MS && rate > 1 ? 'catching-up' : 'replaying';
    }

    this.emitSnapshot();
  }

  seekToBehindLive(behindLiveMs: number): void {
    if (!this.sourceBuffer || this.sourceBuffer.buffered.length === 0) return;

    this.resumeAudioContext();

    const maxBehindLive = Math.min(this.config.rewindWindowMs, this.getAvailableBufferMs());
    const clampedBehindLiveMs = clamp(behindLiveMs, 0, maxBehindLive);
    const bufferedStartMs = this.getBufferedStartMs();
    const bufferedEndMs = this.getBufferedEndMs();
    const rawTargetMs = bufferedEndMs - clampedBehindLiveMs;
    const targetMs = clamp(rawTargetMs, bufferedStartMs + SEEK_PADDING_MS, bufferedEndMs - SEEK_PADDING_MS);

    if (!Number.isFinite(targetMs)) {
      return;
    }

    this.syncReplayOutput();
    this.muteLiveAudio();

    this.replayAudio.currentTime = targetMs / 1000;
    this.replayAudio.playbackRate = this.playbackRate;
    this.mode = clampedBehindLiveMs > LIVE_EPSILON_MS && this.playbackRate > 1 ? 'catching-up' : 'replaying';

    this.replayAudio.play().catch(() => {});
    this.emitSnapshot();
  }

  goLive(): void {
    this.mode = 'live';
    this.replayAudio.pause();
    this.restoreLiveAudio();
    this.emitSnapshot();
  }

  private failController(message: string, error?: Error | Event): void {
    logControllerError(message, error);

    this.destroy();
    this.supported = false;
    this.mode = 'live';
    this.emitSnapshot();
  }

  private createMediaSourcePipeline(): boolean {
    try {
      this.mediaSource = new MediaSource();
      this.mediaSource.addEventListener('sourceopen', this.boundHandleSourceOpen);
      this.objectUrl = URL.createObjectURL(this.mediaSource);
      this.replayAudio.src = this.objectUrl;
      this.scheduleSourceOpenTimeout();

      return true;
    } catch (error) {
      this.failController('Failed to create MediaSource pipeline', error as Error);
      return false;
    }
  }

  private releaseMediaSourcePipeline(): void {
    this.clearSourceOpenTimeout();

    if (this.sourceBuffer) {
      this.sourceBuffer.removeEventListener('updateend', this.boundHandleSourceUpdateEnd);
      this.sourceBuffer = null;
    }

    if (this.mediaSource) {
      this.mediaSource.removeEventListener('sourceopen', this.boundHandleSourceOpen);

      if (this.mediaSource.readyState === 'open') {
        try {
          this.mediaSource.endOfStream();
        } catch (error) {
          // Ignore teardown endOfStream failures.
        }
      }

      this.mediaSource = null;
    }

    if (this.objectUrl) {
      URL.revokeObjectURL(this.objectUrl);
      this.objectUrl = null;
    }

    this.pendingAppendDurationMs = null;
  }

  private scheduleSourceOpenTimeout(): void {
    this.clearSourceOpenTimeout();
    this.sourceOpenTimeout = window.setTimeout(() => {
      if (!this.sourceBuffer) {
        this.handleSourcePipelineFailure('Source buffer did not open in time');
      }
    }, SOURCE_OPEN_TIMEOUT_MS);
  }

  private clearSourceOpenTimeout(): void {
    if (this.sourceOpenTimeout) {
      window.clearTimeout(this.sourceOpenTimeout);
      this.sourceOpenTimeout = null;
    }
  }

  private stopRecorder(): void {
    if (!this.recorder) return;

    if (this.recorderDataListener) {
      this.recorder.removeEventListener('dataavailable', this.recorderDataListener);
      this.recorderDataListener = null;
    }

    if (this.recorderErrorListener) {
      this.recorder.removeEventListener('error', this.recorderErrorListener);
      this.recorderErrorListener = null;
    }

    if (this.recorder.state !== 'inactive') {
      try {
        this.recorder.stop();
      } catch (error) {
        logControllerError('Failed to stop MediaRecorder cleanly', error as Error);
      }
    }

    this.recorder = null;
  }

  private clearChunkQueue(): void {
    this.chunkQueue.length = 0;
    this.queuedBytes = 0;
    this.pendingAppendDurationMs = null;
  }

  private getMaxQueuedChunks(): number {
    const estimatedChunks = Math.ceil(
      (this.config.rewindWindowMs + (PRUNE_PADDING_MS * 2)) / Math.max(250, this.config.chunkDurationMs),
    );

    return clamp(estimatedChunks * 3, 24, 720);
  }

  private enqueueChunk(chunk: PendingChunk): void {
    if (chunk.data.byteLength > MAX_QUEUE_BYTES) {
      logControllerError('Dropping oversized live rewind chunk');
      return;
    }

    const maxQueuedChunks = this.getMaxQueuedChunks();

    while (
      this.chunkQueue.length >= maxQueuedChunks
      || (this.queuedBytes + chunk.data.byteLength > MAX_QUEUE_BYTES && this.chunkQueue.length > 0)
    ) {
      const droppedChunk = this.chunkQueue.shift();

      if (!droppedChunk) break;
      this.queuedBytes = Math.max(0, this.queuedBytes - droppedChunk.data.byteLength);
    }

    if (this.queuedBytes + chunk.data.byteLength > MAX_QUEUE_BYTES) {
      logControllerError('Dropping live rewind chunk because queue byte cap was reached');
      return;
    }

    this.chunkQueue.push(chunk);
    this.queuedBytes += chunk.data.byteLength;
  }

  private handleSourcePipelineFailure(message: string, error?: Error): void {
    logControllerError(message, error);

    if (this.mediaSourceResetCount >= MAX_MEDIA_SOURCE_RESETS) {
      this.failController('Exceeded MediaSource recovery attempts', error);
      return;
    }

    this.mediaSourceResetCount += 1;
    this.mode = 'live';
    this.replayAudio.pause();
    this.restoreLiveAudio();

    this.releaseMediaSourcePipeline();
    this.clearChunkQueue();
    this.timelineEndMs = 0;

    if (!this.createMediaSourcePipeline()) {
      return;
    }

    this.emitSnapshot();
  }

  private restoreElementMute(element: HTMLAudioElement): void {
    if (!this.mutedState.has(element)) return;

    const nextElement = element;
    nextElement.muted = this.mutedState.get(element) ?? false;
    this.mutedState.delete(element);
  }

  private emitSnapshot(): void {
    const currentPositionMs = this.mode === 'live'
      ? this.timelineEndMs
      : Math.max(this.getBufferedStartMs(), this.replayAudio.currentTime * 1000);

    this.onSnapshot({
      supported: this.supported,
      availableBufferMs: this.getAvailableBufferMs(),
      rewindWindowMs: this.config.rewindWindowMs,
      currentPositionMs,
      timelineEndMs: this.timelineEndMs,
      behindLiveMs: Math.max(0, this.timelineEndMs - currentPositionMs),
      mode: this.mode,
      playbackRate: this.playbackRate,
      hasBufferedAudio: this.getAvailableBufferMs() >= this.config.minBufferBeforeSeekMs,
    });
  }

  private startRecorder(): void {
    if (!this.destinationNode || !this.mimeType) return;

    try {
      this.recorder = new MediaRecorder(this.destinationNode.stream, {
        mimeType: this.mimeType,
      });
    } catch (error) {
      this.failController('Failed to create MediaRecorder', error as Error);
      return;
    }

    this.recorderDataListener = (event: BlobEvent) => {
      if (!event.data || event.data.size === 0) return;

      const nowMs = performance.now();
      const durationMs = Math.max(250, nowMs - this.lastChunkPerfMs);
      this.lastChunkPerfMs = nowMs;

      this.chunkReadChain = this.chunkReadChain.then(async () => {
        const data = await event.data.arrayBuffer();

        this.enqueueChunk({
          data,
          durationMs,
        });
        this.processChunkQueue();
      }).catch((error) => {
        logControllerError('Live rewind chunk processing failed', error as Error);
      });
    };
    this.recorderErrorListener = (event: Event) => {
      logControllerError('Live rewind recorder error', event);
      this.failController('Live rewind recorder error', event);
    };

    this.recorder.addEventListener('dataavailable', this.recorderDataListener);
    this.recorder.addEventListener('error', this.recorderErrorListener);

    try {
      this.recorder.start(this.config.chunkDurationMs);
    } catch (error) {
      this.failController('Failed to start MediaRecorder', error as Error);
    }
  }

  private handleSourceOpen(): void {
    if (!this.mediaSource || !this.mimeType) return;
    if (this.mediaSource.readyState !== 'open') return;
    this.clearSourceOpenTimeout();

    try {
      this.sourceBuffer = this.mediaSource.addSourceBuffer(this.mimeType);
      this.sourceBuffer.mode = 'sequence';
      this.sourceBuffer.addEventListener('updateend', this.boundHandleSourceUpdateEnd);
      this.mediaSourceResetCount = 0;
      this.processChunkQueue();
    } catch (error) {
      this.handleSourcePipelineFailure('Failed to initialize source buffer', error as Error);
    }
  }

  private handleSourceUpdateEnd(): void {
    if (this.pendingAppendDurationMs != null) {
      this.timelineEndMs += this.pendingAppendDurationMs;
      this.pendingAppendDurationMs = null;
    }

    this.pruneBuffer();
    if (!this.sourceBuffer?.updating) {
      this.processChunkQueue();
    }

    this.emitSnapshot();
  }

  private processChunkQueue(): void {
    if (!this.sourceBuffer || this.sourceBuffer.updating || this.chunkQueue.length === 0) {
      return;
    }

    const nextChunk = this.chunkQueue.shift();

    if (!nextChunk) return;

    this.pendingAppendDurationMs = nextChunk.durationMs;
    this.queuedBytes = Math.max(0, this.queuedBytes - nextChunk.data.byteLength);

    try {
      this.sourceBuffer.appendBuffer(nextChunk.data);
    } catch (error) {
      this.pendingAppendDurationMs = null;
      this.handleSourcePipelineFailure('Failed to append audio chunk to source buffer', error as Error);
    }
  }

  private pruneBuffer(): void {
    if (!this.sourceBuffer || this.sourceBuffer.updating) {
      return;
    }

    let bufferedLength = 0;
    try {
      bufferedLength = this.sourceBuffer.buffered.length;
    } catch (error) {
      this.handleSourcePipelineFailure('Failed to read source buffer metadata', error as Error);
      return;
    }

    if (bufferedLength === 0) return;

    try {
      const bufferedStartSec = this.sourceBuffer.buffered.start(0);
      const bufferedEndSec = this.sourceBuffer.buffered.end(bufferedLength - 1);
      const pruneBeforeSec = Math.max(0, bufferedEndSec - ((this.config.rewindWindowMs + PRUNE_PADDING_MS) / 1000));
      const currentReplayTimeSec = this.mode === 'live'
        ? Number.POSITIVE_INFINITY
        : Math.max(0, this.replayAudio.currentTime - 0.5);
      const removeUntilSec = Math.min(pruneBeforeSec, currentReplayTimeSec);

      if (removeUntilSec - bufferedStartSec < 0.25) {
        return;
      }

      this.sourceBuffer.remove(0, removeUntilSec);
    } catch (error) {
      this.handleSourcePipelineFailure('Failed to prune source buffer', error as Error);
    }
  }

  private static getConfiguredMediaTagSelector(): string {
    const configuredSelector = (window as Window & {
      meetingClientSettings?: {
        public?: {
          media?: {
            mediaTag?: string;
          };
        };
      };
    }).meetingClientSettings?.public?.media?.mediaTag;

    if (typeof configuredSelector === 'string' && configuredSelector.trim().length > 0) {
      return configuredSelector;
    }

    return DEFAULT_REMOTE_MEDIA_SELECTOR;
  }

  private static safeQuerySelector(selector: string): Element | null {
    try {
      return document.querySelector(selector);
    } catch (error) {
      logControllerError(`Invalid media selector for live rewind: "${selector}"`, error as Error);
      return null;
    }
  }

  private static isLiveAudioElement(element: Element | null): element is HTMLAudioElement {
    if (!(element instanceof HTMLAudioElement)) return false;
    if (!(element.srcObject instanceof MediaStream)) return false;

    return element.srcObject.getAudioTracks().length > 0;
  }

  private static getPrimaryLiveAudioElement(): HTMLAudioElement | null {
    const configuredSelector = LiveRewindController.getConfiguredMediaTagSelector();
    const configuredElement = LiveRewindController.safeQuerySelector(configuredSelector);

    if (LiveRewindController.isLiveAudioElement(configuredElement)) {
      return configuredElement;
    }

    if (configuredSelector !== DEFAULT_REMOTE_MEDIA_SELECTOR) {
      const defaultElement = LiveRewindController.safeQuerySelector(DEFAULT_REMOTE_MEDIA_SELECTOR);

      if (LiveRewindController.isLiveAudioElement(defaultElement)) {
        return defaultElement;
      }
    }

    return null;
  }

  private getTrackedSourceElements(): HTMLAudioElement[] {
    return Array.from(this.sourceEntries.values()).map((entry) => entry.element);
  }

  private syncAudioSources(): void {
    if (!this.audioContext || !this.destinationNode) return;

    const candidate = LiveRewindController.getPrimaryLiveAudioElement();
    const nextKey = candidate?.srcObject instanceof MediaStream
      ? candidate.srcObject.id
      : null;

    if (candidate && nextKey) {
      const stream = candidate.srcObject as MediaStream;
      const currentEntry = this.sourceEntries.get(nextKey);

      if (!currentEntry) {
        this.connectSource(nextKey, candidate, stream);
      } else if (currentEntry.element !== candidate) {
        this.disconnectSource(nextKey);
        this.connectSource(nextKey, candidate, stream);
      }

      Array.from(this.sourceEntries.keys()).forEach((key) => {
        if (key !== nextKey) {
          this.disconnectSource(key);
        }
      });

      if (this.mode !== 'live') {
        this.muteElement(candidate);
      }
    } else {
      Array.from(this.sourceEntries.keys()).forEach((key) => {
        this.disconnectSource(key);
      });
    }

    if (this.mode !== 'live') {
      this.syncReplayOutput();
    }
  }

  private disconnectSource(key: string): void {
    const entry = this.sourceEntries.get(key);

    if (!entry) return;

    this.restoreElementMute(entry.element);
    entry.element.removeEventListener('volumechange', entry.onVolumeChange);
    entry.gainNode.disconnect();
    entry.sourceNode.disconnect();
    this.sourceEntries.delete(key);
  }

  private muteLiveAudio(): void {
    const trackedElements = this.getTrackedSourceElements();

    if (trackedElements.length > 0) {
      trackedElements.forEach((element) => this.muteElement(element));
      return;
    }

    const candidate = LiveRewindController.getPrimaryLiveAudioElement();
    if (candidate) this.muteElement(candidate);
  }

  private muteElement(element: HTMLAudioElement): void {
    if (!this.mutedState.has(element)) {
      this.mutedState.set(element, element.muted);
    }

    const nextElement = element;
    nextElement.muted = true;
  }

  private restoreLiveAudio(): void {
    this.getTrackedSourceElements().forEach((element) => {
      this.restoreElementMute(element);
    });

    const candidate = LiveRewindController.getPrimaryLiveAudioElement();
    if (candidate) this.restoreElementMute(candidate);
  }

  private syncReplayOutput(): void {
    const trackedElement = this.getTrackedSourceElements()[0];
    const fallbackElement = LiveRewindController.getPrimaryLiveAudioElement();
    const referenceElement = (trackedElement ?? fallbackElement) as SinkAwareAudioElement | null;

    if (!referenceElement) return;

    this.replayAudio.volume = referenceElement.volume;

    if (referenceElement.sinkId && typeof this.replayAudio.setSinkId === 'function') {
      this.replayAudio.setSinkId(referenceElement.sinkId).catch(() => {});
    }
  }

  private handleReplayEnded(): void {
    const behindLiveMs = this.getBehindLiveMs();

    if (behindLiveMs <= LIVE_EPSILON_MS) {
      this.goLive();
      return;
    }

    this.replayAudio.play().catch(() => {});
  }

  private handleTick(): void {
    if (this.mode !== 'live') {
      const behindLiveMs = this.getBehindLiveMs();

      if (behindLiveMs <= LIVE_EPSILON_MS) {
        this.goLive();
        return;
      }

      this.mode = this.playbackRate > 1 ? 'catching-up' : 'replaying';
    }

    this.emitSnapshot();
  }

  private resumeAudioContext(): void {
    if (!this.audioContext || this.audioContext.state === 'running') return;

    this.audioContext.resume().catch(() => {});
  }

  private getBufferedLength(): number {
    if (!this.sourceBuffer) return 0;

    try {
      return this.sourceBuffer.buffered.length;
    } catch (error) {
      logControllerError('Failed to read source buffer length', error as Error);
      return 0;
    }
  }

  private getAvailableBufferMs(): number {
    if (!this.sourceBuffer) {
      return 0;
    }
    const bufferedLength = this.getBufferedLength();
    if (bufferedLength === 0) return 0;

    try {
      const startMs = this.sourceBuffer.buffered.start(0) * 1000;
      const endMs = this.sourceBuffer.buffered.end(bufferedLength - 1) * 1000;

      return Math.max(0, endMs - startMs);
    } catch (error) {
      logControllerError('Failed to read source buffer duration', error as Error);
      return 0;
    }
  }

  private getBufferedStartMs(): number {
    if (!this.sourceBuffer) {
      return 0;
    }
    if (this.getBufferedLength() === 0) return 0;

    try {
      return this.sourceBuffer.buffered.start(0) * 1000;
    } catch (error) {
      logControllerError('Failed to read source buffer start', error as Error);
      return 0;
    }
  }

  private getBufferedEndMs(): number {
    if (!this.sourceBuffer) {
      return this.timelineEndMs;
    }
    const bufferedLength = this.getBufferedLength();
    if (bufferedLength === 0) return this.timelineEndMs;

    try {
      return this.sourceBuffer.buffered.end(bufferedLength - 1) * 1000;
    } catch (error) {
      logControllerError('Failed to read source buffer end', error as Error);
      return this.timelineEndMs;
    }
  }

  private getBehindLiveMs(): number {
    return Math.max(0, this.timelineEndMs - (this.replayAudio.currentTime * 1000));
  }

  private connectSource(key: string, element: HTMLAudioElement, stream: MediaStream): void {
    if (!this.audioContext || !this.destinationNode) return;

    const sourceNode = this.audioContext.createMediaStreamSource(stream);
    const gainNode = this.audioContext.createGain();
    const onVolumeChange = () => {
      gainNode.gain.value = element.volume;
      this.replayAudio.volume = element.volume;
    };

    sourceNode.connect(gainNode);
    gainNode.connect(this.destinationNode);
    element.addEventListener('volumechange', onVolumeChange);
    onVolumeChange();

    this.sourceEntries.set(key, {
      element,
      stream,
      sourceNode,
      gainNode,
      onVolumeChange,
    });
  }
}

export default LiveRewindController;
