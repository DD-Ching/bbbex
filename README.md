# BigBlueButton Live Rewind (Prototype)

## 1. What this is
A prototype feature that enables short-window rewind and catch-up playback for live BBB audio streams.

## 2. Current Status
- UI implemented
- Core logic implemented
- P0 hardening applied
- Verified in standalone harness
- NOT validated in full BBB meeting runtime

## 3. Why not merged / PR
This feature has not been validated in a real BBB meeting runtime environment with full media stack (SFU, FreeSWITCH, etc.).

## 4. How to run (harness only)
```bash
cd bigbluebutton-html5
npx webpack --config webpack.live-rewind-harness.config.js --mode production
node tools/run-live-rewind-harness.mjs
```

## 5. Safety design
- Feature flag OFF by default
- No impact on stock BBB behavior when disabled
