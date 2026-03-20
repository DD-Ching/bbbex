import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import LiveRewindController, { LiveRewindMode, LiveRewindSnapshot } from './controller';
import { getLiveRewindConfig, isLiveRewindEnabled } from './config';
import Styled from './styles';

const LIVE_THRESHOLD_MS = 750;

const intlMessages = defineMessages({
  title: {
    id: 'app.liveRewind.title',
    description: 'Live rewind panel title',
    defaultMessage: 'Audio catch-up',
  },
  live: {
    id: 'app.liveRewind.live',
    description: 'Live rewind live state',
    defaultMessage: 'Live',
  },
  replaying: {
    id: 'app.liveRewind.replaying',
    description: 'Live rewind replaying state',
    defaultMessage: 'Replaying',
  },
  catchingUp: {
    id: 'app.liveRewind.catchingUp',
    description: 'Live rewind catching up state',
    defaultMessage: 'Catching up',
  },
  backToLive: {
    id: 'app.liveRewind.backToLive',
    description: 'Return to live playback',
    defaultMessage: 'Back to Live',
  },
  liveEdge: {
    id: 'app.liveRewind.liveEdge',
    description: 'Live edge summary',
    defaultMessage: 'At the live edge',
  },
  behindLive: {
    id: 'app.liveRewind.behindLive',
    description: 'Behind live summary',
    defaultMessage: '{behind} behind live',
  },
  buffering: {
    id: 'app.liveRewind.buffering',
    description: 'Buffering summary',
    defaultMessage: 'Buffering {buffered} of {target}',
  },
  footer: {
    id: 'app.liveRewind.footer',
    description: 'Footer text for available rewind buffer',
    defaultMessage: 'Window {window} • Buffered {buffered}',
  },
  liveEdgeLabel: {
    id: 'app.liveRewind.liveEdgeLabel',
    description: 'Live edge label on the timeline',
    defaultMessage: 'LIVE',
  },
  unsupported: {
    id: 'app.liveRewind.unsupported',
    description: 'Unsupported browser message',
    defaultMessage: 'This browser does not support the local audio rewind demo.',
  },
});

const EMPTY_SNAPSHOT: LiveRewindSnapshot = {
  supported: true,
  availableBufferMs: 0,
  rewindWindowMs: 0,
  currentPositionMs: 0,
  timelineEndMs: 0,
  behindLiveMs: 0,
  mode: 'live',
  playbackRate: 1,
  hasBufferedAudio: false,
};

const clamp = (value: number, min: number, max: number): number => {
  return Math.min(Math.max(value, min), max);
};

const formatDuration = (valueMs: number): string => {
  const totalSeconds = Math.max(0, Math.round(valueMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
};

const getModeMessage = (mode: LiveRewindMode) => {
  switch (mode) {
    case 'catching-up':
      return intlMessages.catchingUp;
    case 'replaying':
      return intlMessages.replaying;
    case 'live':
    default:
      return intlMessages.live;
  }
};

interface LiveRewindContainerProps {
  onSnapshotChange?: (snapshot: LiveRewindSnapshot) => void;
}

const LiveRewindContainer: React.FC<LiveRewindContainerProps> = ({ onSnapshotChange }) => {
  const intl = useIntl();
  const replayAudioRef = useRef<HTMLAudioElement>(null);
  const controllerRef = useRef<LiveRewindController | null>(null);
  const [snapshot, setSnapshot] = useState<LiveRewindSnapshot>(EMPTY_SNAPSHOT);
  const [selectedRate, setSelectedRate] = useState<number>(1);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState<number | null>(null);

  const featureEnabled = useMemo(() => isLiveRewindEnabled(), []);
  const config = useMemo(() => getLiveRewindConfig(), []);

  useEffect(() => {
    setSelectedRate(config.playbackRates[0] ?? 1);
  }, [config.playbackRates]);

  useEffect(() => {
    controllerRef.current?.setPlaybackRate(selectedRate);
  }, [selectedRate]);

  useEffect(() => {
    if (onSnapshotChange) {
      onSnapshotChange(snapshot);
    }
  }, [onSnapshotChange, snapshot]);

  useEffect(() => {
    if (!featureEnabled || !replayAudioRef.current) return undefined;

    const controller = new LiveRewindController(config, replayAudioRef.current, setSnapshot);
    controllerRef.current = controller;
    controller.start();

    return () => {
      controller.destroy();
      controllerRef.current = null;
    };
  }, [config, featureEnabled]);

  const availableWindowMs = Math.min(snapshot.availableBufferMs, config.rewindWindowMs);
  const sliderMax = Math.max(availableWindowMs, 1);
  const bufferedStartMs = Math.max(0, snapshot.timelineEndMs - availableWindowMs);
  const liveTimelineValue = clamp(snapshot.currentPositionMs - bufferedStartMs, 0, sliderMax);
  const sliderValue = isScrubbing && scrubValue != null
    ? scrubValue
    : liveTimelineValue;
  const previewBehindLiveMs = isScrubbing && scrubValue != null
    ? Math.max(0, availableWindowMs - scrubValue)
    : snapshot.behindLiveMs;
  const showPanel = featureEnabled
    && (!snapshot.supported || snapshot.availableBufferMs > 0 || snapshot.mode !== 'live');

  const commitSeek = useCallback(() => {
    if (!controllerRef.current) return;

    if (!snapshot.supported || availableWindowMs < config.minBufferBeforeSeekMs) {
      setIsScrubbing(false);
      setScrubValue(null);
      return;
    }

    const nextSliderValue = clamp(scrubValue ?? liveTimelineValue, 0, sliderMax);
    const nextBehindLiveMs = Math.max(0, availableWindowMs - nextSliderValue);

    if (nextBehindLiveMs <= LIVE_THRESHOLD_MS) {
      controllerRef.current.goLive();
    } else {
      controllerRef.current.seekToBehindLive(nextBehindLiveMs);
    }

    setIsScrubbing(false);
    setScrubValue(null);
  }, [
    availableWindowMs,
    config.minBufferBeforeSeekMs,
    liveTimelineValue,
    scrubValue,
    sliderMax,
    snapshot.supported,
  ]);

  const handleSliderChange = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    setIsScrubbing(true);
    setScrubValue(Number(event.target.value));
  }, []);

  const summary = useMemo(() => {
    if (!snapshot.supported) {
      return intl.formatMessage(intlMessages.unsupported);
    }

    if (availableWindowMs < config.minBufferBeforeSeekMs) {
      return intl.formatMessage(intlMessages.buffering, {
        buffered: formatDuration(availableWindowMs),
        target: formatDuration(config.rewindWindowMs),
      });
    }

    if (previewBehindLiveMs <= LIVE_THRESHOLD_MS) {
      return intl.formatMessage(intlMessages.liveEdge);
    }

    return intl.formatMessage(intlMessages.behindLive, {
      behind: formatDuration(previewBehindLiveMs),
    });
  }, [
    availableWindowMs,
    config.minBufferBeforeSeekMs,
    config.rewindWindowMs,
    intl,
    previewBehindLiveMs,
    snapshot.supported,
  ]);

  if (!featureEnabled) return null;

  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={replayAudioRef} hidden />
      {showPanel && (
        <Styled.Panel data-test="liveRewindPanel">
          {!snapshot.supported ? (
            <Styled.Unsupported>{intl.formatMessage(intlMessages.unsupported)}</Styled.Unsupported>
          ) : (
            <>
              <Styled.Header>
                <Styled.Title>{intl.formatMessage(intlMessages.title)}</Styled.Title>
                <Styled.ModeBadge $mode={snapshot.mode}>
                  <span data-test="liveRewindMode">{intl.formatMessage(getModeMessage(snapshot.mode))}</span>
                </Styled.ModeBadge>
                <Styled.Summary data-test="liveRewindSummary">{summary}</Styled.Summary>
                <Styled.BackToLiveButton
                  type="button"
                  data-test="liveRewindGoLive"
                  disabled={snapshot.mode === 'live'}
                  onClick={() => controllerRef.current?.goLive()}
                >
                  {intl.formatMessage(intlMessages.backToLive)}
                </Styled.BackToLiveButton>
              </Styled.Header>
              <Styled.TimelineRow>
                <Styled.EdgeLabel>{`-${formatDuration(availableWindowMs)}`}</Styled.EdgeLabel>
                <Styled.Timeline
                  data-test="liveRewindSlider"
                  aria-label={intl.formatMessage(intlMessages.title)}
                  type="range"
                  min={0}
                  max={sliderMax}
                  step={250}
                  value={sliderValue}
                  disabled={availableWindowMs < config.minBufferBeforeSeekMs}
                  $fillPercent={(sliderValue / sliderMax) * 100}
                  onChange={handleSliderChange}
                  onMouseUp={commitSeek}
                  onTouchEnd={commitSeek}
                  onKeyUp={commitSeek}
                />
                <Styled.EdgeLabel>{intl.formatMessage(intlMessages.liveEdgeLabel)}</Styled.EdgeLabel>
              </Styled.TimelineRow>
              <Styled.Footer>
                <Styled.FooterText>
                  {intl.formatMessage(intlMessages.footer, {
                    window: formatDuration(config.rewindWindowMs),
                    buffered: formatDuration(availableWindowMs),
                  })}
                </Styled.FooterText>
                <Styled.PlaybackRates>
                  {config.playbackRates.map((rate) => (
                    <Styled.PlaybackRateButton
                      key={rate}
                      type="button"
                      data-test={`liveRewindRate-${String(rate).replace('.', '_')}`}
                      $active={selectedRate === rate}
                      onClick={() => setSelectedRate(rate)}
                    >
                      {`${rate}x`}
                    </Styled.PlaybackRateButton>
                  ))}
                </Styled.PlaybackRates>
              </Styled.Footer>
            </>
          )}
        </Styled.Panel>
      )}
    </>
  );
};

export default LiveRewindContainer;
