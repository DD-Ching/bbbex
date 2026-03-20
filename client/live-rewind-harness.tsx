/* eslint-disable new-cap, no-nested-ternary, react/jsx-one-expression-per-line */
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider } from 'react-intl';
import type MeetingClientSettings from '/imports/ui/Types/meetingClientSettings';
import type { LiveRewindConfig } from '/imports/ui/components/live-rewind/types';

const LIVE_THRESHOLD_MS = 750;

interface HarnessLogEntry {
  timestampMs: number;
  message: string;
}

interface HarnessStatus {
  started: boolean;
  pulses: number;
  bufferMs: number;
  mode: string;
  behindLiveMs: number;
  replayCurrentTimeMs: number;
  replayPaused: boolean;
  replayPlaybackRate: number;
}

interface SnapshotLike {
  supported: boolean;
  availableBufferMs: number;
  rewindWindowMs: number;
  currentPositionMs: number;
  timelineEndMs: number;
  behindLiveMs: number;
  mode: string;
  playbackRate: number;
  hasBufferedAudio: boolean;
}

interface LiveRewindControllerInstance {
  start: () => void;
  destroy: () => void;
  setPlaybackRate: (rate: number) => void;
  seekToBehindLive: (behindLiveMs: number) => void;
  goLive: () => void;
}

type LiveRewindContainerType = React.ComponentType<{
  onSnapshotChange?: (snapshot: SnapshotLike) => void;
}>;

type LiveRewindControllerCtor = new (
  config: LiveRewindConfig,
  replayAudio: HTMLAudioElement,
  onSnapshot: (snapshot: SnapshotLike) => void,
) => LiveRewindControllerInstance;

type HarnessMeetingClientSettings = MeetingClientSettings & {
  public: MeetingClientSettings['public'] & {
    app: MeetingClientSettings['public']['app'] & {
      liveRewind?: Partial<LiveRewindConfig>;
    };
  };
};

declare global {
  interface Window {
    liveRewindHarnessLogs?: HarnessLogEntry[];
    liveRewindHarnessStatus?: HarnessStatus;
  }
}

const rewindConfig: LiveRewindConfig = {
  enabled: false,
  rewindWindowMs: 12000,
  chunkDurationMs: 500,
  minBufferBeforeSeekMs: 3000,
  playbackRates: [1, 1.25, 1.5, 2],
};

type HarnessMode = 'on' | 'off';
const HARNESS_MODE_QUERY_KEY = 'harnessMode';

const getHarnessMode = (): HarnessMode => {
  try {
    const mode = new URLSearchParams(window.location.search).get(HARNESS_MODE_QUERY_KEY)?.toLowerCase();

    if (mode === 'off' || mode === '0' || mode === 'false') {
      return 'off';
    }
  } catch (error) {
    return 'on';
  }

  return 'on';
};

const emptySnapshot: SnapshotLike = {
  supported: true,
  availableBufferMs: 0,
  rewindWindowMs: rewindConfig.rewindWindowMs,
  currentPositionMs: 0,
  timelineEndMs: 0,
  behindLiveMs: 0,
  mode: 'live',
  playbackRate: 1,
  hasBufferedAudio: false,
};

const setupClientSettings = (harnessMode: HarnessMode) => {
  const meetingSettings = {
    public: {
      app: {
        ...({} as MeetingClientSettings['public']['app']),
        liveRewind: rewindConfig,
        askForConfirmationOnLeave: false,
        defaultSettings: {
          application: {
            selectedLayout: 'custom',
            animations: true,
            chatAudioAlerts: false,
            chatPushAlerts: false,
            userJoinAudioAlerts: false,
            userJoinPushAlerts: false,
            userLeaveAudioAlerts: false,
            userLeavePushAlerts: false,
            raiseHandAudioAlerts: false,
            raiseHandPushAlerts: false,
            guestWaitingAudioAlerts: false,
            guestWaitingPushAlerts: false,
            wakeLock: false,
            paginationEnabled: true,
            whiteboardToolbarAutoHide: false,
            pushToTalkEnabled: false,
            autoCloseReactionsBar: true,
            darkTheme: false,
            fallbackLocale: 'en',
            overrideLocale: null,
          },
          audio: {
            inputDeviceId: 'undefined',
            outputDeviceId: 'undefined',
          },
          dataSaving: {
            viewParticipantsWebcams: true,
            viewScreenshare: true,
          },
          transcription: {
            partialUtterances: true,
            minUtteranceLength: 1,
          },
        },
        cdn: '',
        basename: '/html5client',
        html5ClientBuild: 'harness',
        bbbServerVersion: 'harness',
      },
      media: {
        ...({} as MeetingClientSettings['public']['media']),
        mediaTag: '#remote-media',
      },
      clientLog: {
        console: {
          enabled: false,
          level: 'debug',
        },
        external: {
          enabled: false,
          level: 'info',
          url: '',
          method: 'POST',
          throttleInterval: 400,
          flushOnClose: true,
          logTag: '',
        },
      },
      captions: {
        ...({} as MeetingClientSettings['public']['captions']),
      },
      chat: {
        ...({} as MeetingClientSettings['public']['chat']),
      },
      kurento: {
        ...({} as MeetingClientSettings['public']['kurento']),
      },
      notes: {
        ...({} as MeetingClientSettings['public']['notes']),
      },
      pads: {
        ...({} as MeetingClientSettings['public']['pads']),
      },
      poll: {
        ...({} as MeetingClientSettings['public']['poll']),
      },
      timer: {
        ...({} as MeetingClientSettings['public']['timer']),
      },
      user: {
        ...({} as MeetingClientSettings['public']['user']),
      },
      virtualBackgrounds: {
        ...({} as MeetingClientSettings['public']['virtualBackgrounds']),
      },
    },
    private: {
      ...({} as MeetingClientSettings['private']),
    },
  } as unknown as HarnessMeetingClientSettings;

  const meetingWindow = window as Window & {
    meetingClientSettings: MeetingClientSettings;
  };

  meetingWindow.meetingClientSettings = meetingSettings as MeetingClientSettings;

  if (harnessMode === 'on') {
    window.sessionStorage.setItem('bbb_live_rewind_demo', 'true');
  } else {
    window.sessionStorage.removeItem('bbb_live_rewind_demo');
  }
};

const baseStyles: Record<string, React.CSSProperties> = {
  page: {
    minHeight: '100vh',
    display: 'grid',
    placeItems: 'center',
    padding: '2rem',
    boxSizing: 'border-box',
  },
  shell: {
    width: 'min(1100px, 100%)',
    display: 'grid',
    gap: '1.25rem',
    gridTemplateColumns: 'minmax(0, 1.4fr) minmax(320px, 0.9fr)',
  },
  stage: {
    minHeight: '72vh',
    borderRadius: '1.5rem',
    border: '1px solid rgba(255,255,255,0.10)',
    background: 'linear-gradient(180deg, rgba(18,30,46,0.92), rgba(9,16,28,0.96))',
    boxShadow: '0 30px 80px rgba(0,0,0,0.35)',
    overflow: 'hidden',
    position: 'relative',
  },
  hero: {
    padding: '1.75rem 1.75rem 1rem',
  },
  h1: {
    margin: 0,
    fontSize: '2rem',
    lineHeight: 1.1,
  },
  subtitle: {
    marginTop: '0.75rem',
    color: 'rgba(230,240,247,0.78)',
    maxWidth: '44rem',
    lineHeight: 1.5,
  },
  pulseRow: {
    display: 'flex',
    gap: '0.5rem',
    flexWrap: 'wrap',
    marginTop: '1rem',
  },
  chip: {
    padding: '0.4rem 0.7rem',
    borderRadius: '999px',
    background: 'rgba(255,255,255,0.08)',
    border: '1px solid rgba(255,255,255,0.12)',
    fontSize: '0.85rem',
  },
  actionsBarHost: {
    position: 'absolute',
    left: '1.25rem',
    right: '1.25rem',
    bottom: '1.25rem',
    height: '5.25rem',
    borderRadius: '1.25rem',
    background: 'rgba(6, 23, 42, 0.96)',
    border: '1px solid rgba(255,255,255,0.08)',
    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.05)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '0 1.25rem',
    boxSizing: 'border-box',
  },
  fauxButton: {
    width: '3rem',
    height: '3rem',
    borderRadius: '999px',
    border: '1px solid rgba(255,255,255,0.16)',
    background: 'rgba(255,255,255,0.06)',
  },
  sidebar: {
    borderRadius: '1.25rem',
    border: '1px solid rgba(255,255,255,0.10)',
    background: 'rgba(9,16,28,0.9)',
    boxShadow: '0 24px 64px rgba(0,0,0,0.26)',
    padding: '1.25rem',
    display: 'grid',
    gap: '1rem',
    alignContent: 'start',
  },
  button: {
    appearance: 'none',
    border: '1px solid rgba(255,255,255,0.14)',
    background: '#0f70d7',
    color: '#fff',
    borderRadius: '999px',
    padding: '0.75rem 1rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  logBox: {
    borderRadius: '1rem',
    background: 'rgba(255,255,255,0.04)',
    border: '1px solid rgba(255,255,255,0.08)',
    padding: '0.75rem',
    minHeight: '18rem',
    maxHeight: '22rem',
    overflow: 'auto',
    fontFamily: 'Consolas, monospace',
    fontSize: '0.8rem',
    lineHeight: 1.45,
    whiteSpace: 'pre-wrap',
  },
  infoGrid: {
    display: 'grid',
    gap: '0.5rem',
  },
  label: {
    color: 'rgba(230,240,247,0.74)',
  },
  panel: {
    position: 'absolute',
    inset: '0.65rem 0',
    display: 'grid',
    gridTemplateRows: 'auto auto',
    gap: '0.45rem',
    alignItems: 'center',
    color: '#f4f8fb',
  },
  panelHeader: {
    display: 'grid',
    gridTemplateColumns: 'auto auto 1fr auto',
    gap: '0.65rem',
    alignItems: 'center',
  },
  panelTitle: {
    fontSize: '0.9rem',
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  modeBadge: {
    padding: '0.2rem 0.55rem',
    borderRadius: '999px',
    fontSize: '0.78rem',
    fontWeight: 700,
    whiteSpace: 'nowrap',
  },
  summary: {
    fontSize: '0.8rem',
    color: 'rgba(230,240,247,0.78)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  goLive: {
    appearance: 'none',
    border: '1px solid rgba(255,255,255,0.14)',
    background: 'rgba(255,255,255,0.08)',
    color: '#fff',
    borderRadius: '999px',
    padding: '0.35rem 0.75rem',
    fontWeight: 700,
    cursor: 'pointer',
  },
  timelineRow: {
    display: 'grid',
    gridTemplateColumns: 'auto 1fr auto auto',
    gap: '0.5rem',
    alignItems: 'center',
  },
  edgeLabel: {
    fontSize: '0.72rem',
    color: 'rgba(230,240,247,0.6)',
    whiteSpace: 'nowrap',
  },
  slider: {
    width: '100%',
    accentColor: '#1ad1a5',
    cursor: 'pointer',
  },
  rateRow: {
    display: 'flex',
    gap: '0.35rem',
  },
  rateButton: {
    appearance: 'none',
    border: '1px solid rgba(255,255,255,0.14)',
    background: 'rgba(255,255,255,0.06)',
    color: '#fff',
    borderRadius: '999px',
    padding: '0.2rem 0.45rem',
    fontSize: '0.72rem',
    cursor: 'pointer',
  },
  placeholder: {
    display: 'grid',
    placeItems: 'center',
    height: '100%',
    color: 'rgba(230,240,247,0.74)',
    fontSize: '0.95rem',
    textAlign: 'center',
    padding: '0 1rem',
  },
};

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max);

const formatMs = (valueMs: number): string => `${(valueMs / 1000).toFixed(2)}s`;

const formatDuration = (valueMs: number): string => {
  const totalSeconds = Math.max(0, Math.round(valueMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

const getModeLabel = (mode: string): string => {
  switch (mode) {
    case 'catching-up':
      return 'Catching Up';
    case 'replaying':
      return 'Replaying';
    case 'live':
    default:
      return 'Live';
  }
};

const getModeBadgeStyle = (mode: string): React.CSSProperties => {
  if (mode === 'catching-up') {
    return {
      ...baseStyles.modeBadge,
      background: 'rgba(244, 175, 58, 0.18)',
      border: '1px solid rgba(244, 175, 58, 0.32)',
      color: '#ffd993',
    };
  }

  if (mode === 'replaying') {
    return {
      ...baseStyles.modeBadge,
      background: 'rgba(48, 167, 255, 0.18)',
      border: '1px solid rgba(48, 167, 255, 0.32)',
      color: '#a7dbff',
    };
  }

  return {
    ...baseStyles.modeBadge,
    background: 'rgba(32, 202, 138, 0.18)',
    border: '1px solid rgba(32, 202, 138, 0.32)',
    color: '#9bf0ca',
  };
};

interface HarnessRewindPanelProps {
  controllerCtor: LiveRewindControllerCtor;
  onSnapshotChange: (snapshot: SnapshotLike) => void;
  pushLog: (message: string) => void;
}

const HarnessRewindPanel: React.FC<HarnessRewindPanelProps> = ({
  controllerCtor,
  onSnapshotChange,
  pushLog,
}) => {
  const replayAudioRef = useRef<HTMLAudioElement>(null);
  const controllerRef = useRef<LiveRewindControllerInstance | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotLike>(emptySnapshot);
  const [selectedRate, setSelectedRate] = useState<number>(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState<number | null>(null);

  useEffect(() => {
    if (!replayAudioRef.current) return undefined;

    const controller = new controllerCtor(rewindConfig, replayAudioRef.current, (nextSnapshot) => {
      setSnapshot(nextSnapshot);
    });

    controllerRef.current = controller;
    controller.start();
    pushLog('LiveRewindController started.');

    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [controllerCtor, pushLog]);

  useEffect(() => {
    controllerRef.current?.setPlaybackRate(selectedRate);
  }, [selectedRate]);

  useEffect(() => {
    onSnapshotChange(snapshot);
  }, [onSnapshotChange, snapshot]);

  const availableWindowMs = Math.min(snapshot.availableBufferMs, rewindConfig.rewindWindowMs);
  const sliderMax = Math.max(availableWindowMs, 1);
  const bufferedStartMs = Math.max(0, snapshot.timelineEndMs - availableWindowMs);
  const liveTimelineValue = clamp(snapshot.currentPositionMs - bufferedStartMs, 0, sliderMax);
  const sliderValue = isScrubbing && scrubValue != null ? scrubValue : liveTimelineValue;
  const previewBehindLiveMs = isScrubbing && scrubValue != null
    ? Math.max(0, availableWindowMs - scrubValue)
    : snapshot.behindLiveMs;
  const canSeek = snapshot.supported && availableWindowMs >= rewindConfig.minBufferBeforeSeekMs;

  const summary = useMemo(() => {
    if (!snapshot.supported) {
      return 'This browser does not support the local audio rewind demo.';
    }

    if (!canSeek) {
      return `Buffering ${formatDuration(availableWindowMs)} of ${formatDuration(rewindConfig.rewindWindowMs)}`;
    }

    if (previewBehindLiveMs <= LIVE_THRESHOLD_MS) {
      return 'At the live edge';
    }

    return `${formatDuration(previewBehindLiveMs)} behind live`;
  }, [availableWindowMs, canSeek, previewBehindLiveMs, snapshot.supported]);

  const commitSeek = useCallback(() => {
    if (!controllerRef.current) return;

    if (!canSeek) {
      setIsScrubbing(false);
      setScrubValue(null);
      return;
    }

    const nextSliderValue = clamp(scrubValue ?? liveTimelineValue, 0, sliderMax);
    const nextBehindLiveMs = Math.max(0, availableWindowMs - nextSliderValue);

    if (nextBehindLiveMs <= LIVE_THRESHOLD_MS) {
      controllerRef.current.goLive();
      pushLog('Seek commit snapped back to live edge.');
    } else {
      controllerRef.current.seekToBehindLive(nextBehindLiveMs);
      pushLog(`Seek commit moved to ${formatMs(nextBehindLiveMs)} behind live.`);
    }

    setIsScrubbing(false);
    setScrubValue(null);
  }, [availableWindowMs, canSeek, liveTimelineValue, pushLog, scrubValue, sliderMax]);

  const handleSliderChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setIsScrubbing(true);
    setScrubValue(Number(event.target.value));
  }, []);

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio id="live-rewind-replay-audio" ref={replayAudioRef} hidden />
      <div style={baseStyles.panel} data-test="liveRewindPanel">
        <div style={baseStyles.panelHeader}>
          <div style={baseStyles.panelTitle}>Audio Catch-up</div>
          <div style={getModeBadgeStyle(snapshot.mode)}>
            <span data-test="liveRewindMode">{getModeLabel(snapshot.mode)}</span>
          </div>
          <div style={baseStyles.summary} data-test="liveRewindSummary">{summary}</div>
          <button
            type="button"
            data-test="liveRewindGoLive"
            onClick={() => {
              controllerRef.current?.goLive();
              pushLog('Back to Live clicked.');
            }}
            disabled={snapshot.mode === 'live'}
            style={{
              ...baseStyles.goLive,
              opacity: snapshot.mode === 'live' ? 0.45 : 1,
              cursor: snapshot.mode === 'live' ? 'default' : 'pointer',
            }}
          >
            Back to Live
          </button>
        </div>
        <div style={baseStyles.timelineRow}>
          <div style={baseStyles.edgeLabel}>{`-${formatDuration(availableWindowMs)}`}</div>
          <input
            data-test="liveRewindSlider"
            type="range"
            min={0}
            max={sliderMax}
            step={250}
            value={sliderValue}
            disabled={!canSeek}
            onChange={handleSliderChange}
            onMouseUp={commitSeek}
            onTouchEnd={commitSeek}
            onKeyUp={commitSeek}
            style={{
              ...baseStyles.slider,
              opacity: canSeek ? 1 : 0.5,
            }}
          />
          <div style={baseStyles.edgeLabel}>LIVE</div>
          <div style={baseStyles.rateRow}>
            {rewindConfig.playbackRates.map((rate) => (
              <button
                key={rate}
                type="button"
                data-test={`liveRewindRate-${String(rate).replace('.', '_')}`}
                style={{
                  ...baseStyles.rateButton,
                  background: selectedRate === rate ? 'rgba(26, 209, 165, 0.18)' : 'rgba(255,255,255,0.06)',
                  border: selectedRate === rate
                    ? '1px solid rgba(26, 209, 165, 0.32)'
                    : '1px solid rgba(255,255,255,0.14)',
                }}
                onClick={() => {
                  setSelectedRate(rate);
                  pushLog(`Playback rate changed to ${rate.toFixed(2)}x.`);
                }}
              >
                {`${rate}x`}
              </button>
            ))}
          </div>
        </div>
      </div>
    </>
  );
};

const HarnessApp: React.FC = () => {
  const startEpochRef = useRef<number>(performance.now());
  const harnessMode = useMemo(() => getHarnessMode(), []);
  const audioContextRef = useRef<AudioContext | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const replayProbeRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const liveRewindContainerRef = useRef<LiveRewindContainerType | null>(null);
  const controllerCtorRef = useRef<LiveRewindControllerCtor | null>(null);
  const [controllerStatus, setControllerStatus] = useState<'booting' | 'loaded' | 'error'>('booting');
  const [componentStatus, setComponentStatus] = useState<'booting' | 'loaded' | 'error'>('booting');
  const [componentError, setComponentError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [pulseCount, setPulseCount] = useState(0);
  const [snapshot, setSnapshot] = useState<SnapshotLike>(emptySnapshot);
  const [replayState, setReplayState] = useState({
    exists: false,
    currentTimeMs: 0,
    paused: true,
    playbackRate: 1,
  });
  const [logs, setLogs] = useState<HarnessLogEntry[]>([]);
  const featureStatusLabel = harnessMode === 'on'
    ? 'Feature ON via sessionStorage override'
    : 'Feature OFF (stock-like mode)';

  const pushLog = useCallback((message: string) => {
    const entry = {
      timestampMs: performance.now() - startEpochRef.current,
      message,
    };

    window.liveRewindHarnessLogs = [...(window.liveRewindHarnessLogs ?? []), entry];
    setLogs((current) => [...current, entry].slice(-24));
    // eslint-disable-next-line no-console
    console.log(`[HARNESS ${formatMs(entry.timestampMs)}] ${message}`);
  }, []);

  useEffect(() => {
    setupClientSettings(harnessMode);
    window.liveRewindHarnessLogs = [];
    window.liveRewindHarnessStatus = {
      started: false,
      pulses: 0,
      bufferMs: 0,
      mode: 'booting',
      behindLiveMs: 0,
      replayCurrentTimeMs: 0,
      replayPaused: true,
      replayPlaybackRate: 1,
    };
    pushLog(`Harness booted. Feature mode: ${harnessMode.toUpperCase()}.`);

    let cancelled = false;

    pushLog('Importing LiveRewindController dynamically.');
    import('/imports/ui/components/live-rewind/controller')
      .then((module) => {
        if (cancelled) return;
        controllerCtorRef.current = module.default as LiveRewindControllerCtor;
        setControllerStatus('loaded');
        pushLog('LiveRewindController imported successfully.');
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setControllerStatus('error');
        pushLog(`LiveRewindController import failed: ${error.name}: ${error.message}`);
      });

    pushLog('Importing LiveRewindContainer dynamically for compatibility check.');
    import('/imports/ui/components/live-rewind/component')
      .then((module) => {
        if (cancelled) return;
        liveRewindContainerRef.current = module.default as LiveRewindContainerType;
        setComponentStatus('loaded');
        pushLog('LiveRewindContainer imported successfully.');
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setComponentStatus('error');
        setComponentError(`${error.name}: ${error.message}`);
        pushLog(`LiveRewindContainer import failed: ${error.name}: ${error.message}`);
      });

    return () => {
      cancelled = true;
    };
  }, [harnessMode, pushLog]);

  useEffect(() => {
    window.liveRewindHarnessStatus = {
      started,
      pulses: pulseCount,
      bufferMs: snapshot.availableBufferMs,
      mode: snapshot.mode,
      behindLiveMs: snapshot.behindLiveMs,
      replayCurrentTimeMs: replayState.currentTimeMs,
      replayPaused: replayState.paused,
      replayPlaybackRate: replayState.playbackRate,
    };
  }, [pulseCount, replayState, snapshot, started]);

  useEffect(() => {
    replayProbeRef.current = setInterval(() => {
      const replayAudio = document.getElementById('live-rewind-replay-audio') as HTMLAudioElement | null;
      if (!replayAudio) return;

      setReplayState({
        exists: true,
        currentTimeMs: replayAudio.currentTime * 1000,
        paused: replayAudio.paused,
        playbackRate: replayAudio.playbackRate,
      });
    }, 250);

    return () => {
      if (replayProbeRef.current) clearInterval(replayProbeRef.current);
    };
  }, []);

  const handleSnapshot = useCallback((nextSnapshot: SnapshotLike) => {
    setSnapshot((previousSnapshot) => {
      const shouldLog = previousSnapshot.mode !== nextSnapshot.mode
        || Math.abs(previousSnapshot.availableBufferMs - nextSnapshot.availableBufferMs) >= 1000
        || Math.abs(previousSnapshot.behindLiveMs - nextSnapshot.behindLiveMs) >= 1000;

      if (shouldLog) {
        pushLog(
          `snapshot mode=${nextSnapshot.mode} buffer=${formatMs(nextSnapshot.availableBufferMs)} `
          + `behind=${formatMs(nextSnapshot.behindLiveMs)} rate=${nextSnapshot.playbackRate.toFixed(2)}`,
        );
      }

      return nextSnapshot;
    });
  }, [pushLog]);

  const startDemo = useCallback(async () => {
    if (started) {
      pushLog('Start ignored because source is already running.');
      return;
    }

    const remoteAudio = remoteAudioRef.current;
    if (!remoteAudio) return;

    const context = new AudioContext();
    const destination = context.createMediaStreamDestination();
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = 'square';
    oscillator.frequency.value = 440;
    gain.gain.value = 0.0001;
    oscillator.connect(gain);
    gain.connect(destination);
    oscillator.start();

    remoteAudio.srcObject = destination.stream;
    remoteAudio.volume = 0.6;

    await context.resume();
    await remoteAudio.play();

    let pulseIndex = 0;
    intervalRef.current = setInterval(() => {
      const now = context.currentTime;
      const frequency = pulseIndex % 2 === 0 ? 440 : 660;

      oscillator.frequency.setValueAtTime(frequency, now);
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.16, now + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

      pulseIndex += 1;
      setPulseCount(pulseIndex);
      pushLog(`live source pulse=${pulseIndex} frequency=${frequency}Hz`);
    }, 1000);

    audioContextRef.current = context;
    setStarted(true);
    pushLog('Live source started and attached to #remote-media.');
  }, [pushLog, started]);

  useEffect(() => {
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      if (audioContextRef.current) audioContextRef.current.close().catch(() => {});
    };
  }, []);

  const logText = useMemo(() => logs.map((entry) => {
    return `${formatMs(entry.timestampMs)} ${entry.message}`;
  }).join('\n'), [logs]);

  const LiveRewindContainer = liveRewindContainerRef.current;

  return (
    <div style={baseStyles.page}>
      <div style={baseStyles.shell}>
        <section style={baseStyles.stage}>
          <div style={baseStyles.hero}>
            <h1 style={baseStyles.h1}>BigBlueButton Live Rewind Harness</h1>
            <div style={baseStyles.subtitle}>
              This harness drives the real BBB `LiveRewindController` with a real browser `MediaStream`
              attached to BBB&apos;s `#remote-media` audio element, while also checking whether the shipping
              `LiveRewindContainer` import path survives in isolation.
            </div>
            <div style={baseStyles.pulseRow}>
              <div style={baseStyles.chip} data-test="harnessFeatureStatus">{featureStatusLabel}</div>
              <div style={baseStyles.chip} data-test="harnessLoadState">Controller: {controllerStatus}</div>
              <div style={baseStyles.chip} data-test="harnessComponentState">Container: {componentStatus}</div>
              <div style={baseStyles.chip} data-test="harnessPulseCount">Pulses: {pulseCount}</div>
              <div style={baseStyles.chip} data-test="harnessBufferValue">Buffer: {formatMs(snapshot.availableBufferMs)}</div>
            </div>
          </div>
          <div style={baseStyles.actionsBarHost} data-test="harnessActionsBarHost">
            <div style={baseStyles.fauxButton} />
            <div style={{ position: 'relative', width: '100%', height: '100%' }}>
              {LiveRewindContainer ? (
                <LiveRewindContainer onSnapshotChange={handleSnapshot} />
              ) : controllerCtorRef.current ? (
                <HarnessRewindPanel
                  controllerCtor={controllerCtorRef.current}
                  onSnapshotChange={handleSnapshot}
                  pushLog={pushLog}
                />
              ) : controllerStatus === 'error' ? (
                <div data-test="harnessPanelPlaceholder" style={baseStyles.placeholder}>
                  LiveRewindController failed to load.
                </div>
              ) : (
                <div data-test="harnessPanelPlaceholder" style={baseStyles.placeholder}>
                  Loading LiveRewindController...
                </div>
              )}
            </div>
            <div style={baseStyles.fauxButton} />
          </div>
          {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
          <audio id="remote-media" ref={remoteAudioRef} />
        </section>

        <aside style={baseStyles.sidebar}>
          <button
            type="button"
            data-test="harnessStartButton"
            onClick={startDemo}
            style={baseStyles.button}
          >
            {started ? 'Source Running' : 'Start Live Audio Source'}
          </button>
          <div style={baseStyles.infoGrid}>
            <div style={baseStyles.label} data-test="harnessModeValue">Mode: {snapshot.mode}</div>
            <div style={baseStyles.label} data-test="harnessBehindValue">Behind Live: {formatMs(snapshot.behindLiveMs)}</div>
            <div style={baseStyles.label} data-test="harnessReplayState">
              Replay: {replayState.exists ? 'attached' : 'pending'} / {replayState.paused ? 'paused' : 'playing'}
            </div>
            <div style={baseStyles.label} data-test="harnessReplayTime">Replay Time: {formatMs(replayState.currentTimeMs)}</div>
            <div style={baseStyles.label} data-test="harnessReplayRate">Replay Rate: {replayState.playbackRate.toFixed(2)}x</div>
            <div style={baseStyles.label} data-test="harnessContainerError">
              Container Check: {componentStatus === 'error' ? componentError : componentStatus}
            </div>
          </div>
          <div style={baseStyles.logBox} data-test="harnessLogs">{logText}</div>
        </aside>
      </div>
    </div>
  );
};

const root = createRoot(document.getElementById('app')!);
root.render(
  <IntlProvider locale="en" messages={{}}>
    <HarnessApp />
  </IntlProvider>,
);
