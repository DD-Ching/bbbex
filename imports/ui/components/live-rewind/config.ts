import { LiveRewindConfig } from './types';

export const LIVE_REWIND_QUERY_PARAM = 'liveRewindDemo';
export const LIVE_REWIND_SESSION_KEY = 'bbb_live_rewind_demo';

const DEFAULT_PLAYBACK_RATES = [1, 1.25, 1.5, 2];
const MIN_REWIND_WINDOW_MS = 15000;
const MAX_REWIND_WINDOW_MS = 600000;
const MIN_CHUNK_DURATION_MS = 250;
const MAX_CHUNK_DURATION_MS = 4000;
const MIN_BUFFER_BEFORE_SEEK_MS = 1000;
const MAX_BUFFER_BEFORE_SEEK_MS = 180000;

const DEFAULT_LIVE_REWIND_CONFIG: LiveRewindConfig = {
  enabled: false,
  rewindWindowMs: 240000,
  chunkDurationMs: 1000,
  minBufferBeforeSeekMs: 15000,
  playbackRates: DEFAULT_PLAYBACK_RATES,
};

type RawLiveRewindConfig = Partial<LiveRewindConfig>;

type WindowWithOptionalLiveRewind = Window & {
  meetingClientSettings?: {
    public?: {
      app?: {
        liveRewind?: RawLiveRewindConfig;
      };
    };
  };
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(Math.max(value, min), max);
};

const coerceNumberInRange = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number => {
  if (typeof value !== 'number' || Number.isNaN(value) || !Number.isFinite(value)) {
    return fallback;
  }

  return clamp(value, min, max);
};

const sanitizePlaybackRates = (rates: unknown): number[] => {
  if (!Array.isArray(rates)) return DEFAULT_PLAYBACK_RATES;

  const uniqueRates = Array.from(new Set(
    rates
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value >= 1 && value <= 2),
  )).sort((left, right) => left - right);

  if (!uniqueRates.includes(1)) {
    uniqueRates.unshift(1);
  }

  return uniqueRates.length > 0 ? uniqueRates : DEFAULT_PLAYBACK_RATES;
};

const getSessionOverride = (): boolean => {
  try {
    const queryOverride = new URLSearchParams(window.location.search).get(LIVE_REWIND_QUERY_PARAM);

    if (queryOverride === '1' || queryOverride === 'true') {
      return true;
    }

    const sessionOverride = window.sessionStorage.getItem(LIVE_REWIND_SESSION_KEY);

    return sessionOverride === '1' || sessionOverride === 'true';
  } catch (error) {
    return false;
  }
};

const getRawConfig = (): RawLiveRewindConfig => {
  const meetingWindow = window as WindowWithOptionalLiveRewind;

  return meetingWindow.meetingClientSettings?.public?.app?.liveRewind ?? {};
};

export const getLiveRewindConfig = (): LiveRewindConfig => {
  const rawConfig = getRawConfig();
  const rewindWindowMs = coerceNumberInRange(
    rawConfig.rewindWindowMs,
    DEFAULT_LIVE_REWIND_CONFIG.rewindWindowMs,
    MIN_REWIND_WINDOW_MS,
    MAX_REWIND_WINDOW_MS,
  );
  const chunkDurationMs = coerceNumberInRange(
    rawConfig.chunkDurationMs,
    DEFAULT_LIVE_REWIND_CONFIG.chunkDurationMs,
    MIN_CHUNK_DURATION_MS,
    MAX_CHUNK_DURATION_MS,
  );
  const minBufferBeforeSeekMs = coerceNumberInRange(
    rawConfig.minBufferBeforeSeekMs,
    DEFAULT_LIVE_REWIND_CONFIG.minBufferBeforeSeekMs,
    MIN_BUFFER_BEFORE_SEEK_MS,
    MAX_BUFFER_BEFORE_SEEK_MS,
  );

  return {
    enabled: Boolean(rawConfig.enabled ?? DEFAULT_LIVE_REWIND_CONFIG.enabled),
    rewindWindowMs,
    chunkDurationMs,
    minBufferBeforeSeekMs: Math.min(minBufferBeforeSeekMs, rewindWindowMs),
    playbackRates: sanitizePlaybackRates(rawConfig.playbackRates),
  };
};

export const isLiveRewindEnabled = (): boolean => {
  const config = getLiveRewindConfig();

  return config.enabled || getSessionOverride();
};

export default {
  getLiveRewindConfig,
  isLiveRewindEnabled,
  LIVE_REWIND_QUERY_PARAM,
  LIVE_REWIND_SESSION_KEY,
};
