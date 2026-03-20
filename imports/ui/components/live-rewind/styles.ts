import styled, { css } from 'styled-components';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';
import {
  colorBlueLightest,
  colorGrayDark,
  colorGrayLight,
  colorGrayLighter,
  colorPrimary,
  colorSuccess,
  colorWhite,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  borderRadiusRounded,
  mdPadding,
  smPadding,
  smPaddingX,
  smPaddingY,
  xsPadding,
} from '/imports/ui/stylesheets/styled-components/general';
import { LiveRewindMode } from './controller';

const modeBadge = {
  live: css`
    background: rgba(0, 128, 129, 0.22);
    color: ${colorWhite};
    border-color: rgba(255, 255, 255, 0.16);
  `,
  replaying: css`
    background: rgba(15, 112, 215, 0.22);
    color: ${colorWhite};
    border-color: rgba(255, 255, 255, 0.16);
  `,
  'catching-up': css`
    background: rgba(84, 161, 243, 0.22);
    color: ${colorWhite};
    border-color: rgba(255, 255, 255, 0.16);
  `,
};

const Panel = styled.div`
  position: absolute;
  left: 50%;
  bottom: calc(100% + 0.5rem);
  transform: translateX(-50%);
  width: min(32rem, calc(100vw - 2rem));
  padding: ${smPaddingX};
  border-radius: ${borderRadiusRounded};
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: rgba(6, 23, 42, 0.96);
  color: ${colorWhite};
  box-shadow: 0 14px 40px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  gap: ${smPadding};
  z-index: 6;

  @media ${smallOnly} {
    width: calc(100vw - 1rem);
    bottom: calc(100% + 0.35rem);
    padding: ${mdPadding};
  }
`;

const Header = styled.div`
  display: flex;
  align-items: center;
  gap: ${smPadding};
  flex-wrap: wrap;
`;

const Title = styled.span`
  font-size: 0.8rem;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: ${colorBlueLightest};
`;

const ModeBadge = styled.span<{ $mode: LiveRewindMode }>`
  padding: ${xsPadding} ${smPadding};
  border-radius: 999px;
  border: 1px solid transparent;
  font-size: 0.72rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  ${({ $mode }) => modeBadge[$mode]}
`;

const Summary = styled.span`
  flex: 1;
  min-width: 10rem;
  color: ${colorBlueLightest};
  font-size: 0.85rem;
`;

const BackToLiveButton = styled.button`
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: ${colorPrimary};
  color: ${colorWhite};
  border-radius: 999px;
  padding: ${smPaddingY} ${smPaddingX};
  font-weight: 700;
  cursor: pointer;

  &:disabled {
    opacity: 0.45;
    cursor: default;
  }
`;

const TimelineRow = styled.div`
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: ${smPadding};
`;

const EdgeLabel = styled.span`
  font-size: 0.75rem;
  color: ${colorGrayLighter};
  white-space: nowrap;
`;

const Timeline = styled.input<{ $fillPercent: number }>`
  appearance: none;
  width: 100%;
  height: 0.45rem;
  border-radius: 999px;
  outline: none;
  cursor: pointer;
  background: linear-gradient(
    90deg,
    rgba(15, 112, 215, 0.95) 0%,
    rgba(15, 112, 215, 0.95) ${({ $fillPercent }) => `${$fillPercent}%`},
    rgba(255, 255, 255, 0.16) ${({ $fillPercent }) => `${$fillPercent}%`},
    rgba(255, 255, 255, 0.16) 100%
  );

  &:disabled {
    opacity: 0.45;
    cursor: default;
  }

  &::-webkit-slider-thumb {
    appearance: none;
    width: 1rem;
    height: 1rem;
    border-radius: 50%;
    border: 2px solid ${colorWhite};
    background: ${colorPrimary};
    box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.12);
  }

  &::-moz-range-thumb {
    width: 1rem;
    height: 1rem;
    border-radius: 50%;
    border: 2px solid ${colorWhite};
    background: ${colorPrimary};
    box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.12);
  }
`;

const Footer = styled.div`
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: ${smPadding};
  flex-wrap: wrap;
`;

const FooterText = styled.span`
  color: ${colorGrayLighter};
  font-size: 0.78rem;
`;

const PlaybackRates = styled.div`
  display: flex;
  gap: ${xsPadding};
`;

const PlaybackRateButton = styled.button<{ $active: boolean }>`
  min-width: 3rem;
  padding: ${smPaddingY} ${smPadding};
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: ${({ $active }) => ($active ? colorSuccess : colorGrayDark)};
  color: ${colorWhite};
  cursor: pointer;
  font-weight: 700;

  &:hover {
    border-color: rgba(255, 255, 255, 0.32);
  }
`;

const Unsupported = styled.div`
  color: ${colorGrayLight};
  font-size: 0.82rem;
`;

export default {
  Panel,
  Header,
  Title,
  ModeBadge,
  Summary,
  BackToLiveButton,
  TimelineRow,
  EdgeLabel,
  Timeline,
  Footer,
  FooterText,
  PlaybackRates,
  PlaybackRateButton,
  Unsupported,
};
