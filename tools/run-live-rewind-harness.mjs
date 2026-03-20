import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');
const distDir = path.join(projectRoot, 'dist-live-rewind-harness');
const port = 4173;
const allowedModes = new Set(['on', 'off']);

const getHarnessMode = () => {
  const modeArg = process.argv.find((arg) => arg.startsWith('--mode='));

  if (modeArg) {
    const value = modeArg.split('=')[1]?.toLowerCase();
    if (allowedModes.has(value)) return value;
    throw new Error(`Invalid --mode value: ${value}. Use --mode=on or --mode=off.`);
  }

  const modeIndex = process.argv.findIndex((arg) => arg === '--mode');
  if (modeIndex >= 0) {
    const value = process.argv[modeIndex + 1]?.toLowerCase();
    if (allowedModes.has(value)) return value;
    throw new Error(`Invalid --mode value: ${value}. Use --mode on or --mode off.`);
  }

  return 'on';
};

const harnessMode = getHarnessMode();
const artifactsDir = path.join(projectRoot, 'artifacts', 'live-rewind-harness', harnessMode);

const candidateBrowsers = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
};

const wait = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const ensureArtifactsDir = async () => {
  await fsp.mkdir(artifactsDir, { recursive: true });
};

const getExecutablePath = () => {
  const browserPath = candidateBrowsers.find((candidate) => fs.existsSync(candidate));

  if (!browserPath) {
    throw new Error('No local Edge/Chrome executable found for Playwright Core.');
  }

  return browserPath;
};

const createStaticServer = () => {
  return http.createServer(async (req, res) => {
    try {
      const parsedPath = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      const requestPath = parsedPath === '/' ? 'index.html' : parsedPath.replace(/^\/+/, '');
      const safePath = path.normalize(decodeURIComponent(requestPath))
        .replace(/^(\.\.[/\\])+/, '')
        .replace(/^[/\\]+/, '');
      const filePath = path.join(distDir, safePath);
      const resolvedPath = path.resolve(filePath);

      if (!resolvedPath.startsWith(path.resolve(distDir))) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }

      const stat = await fsp.stat(resolvedPath);
      const finalPath = stat.isDirectory() ? path.join(resolvedPath, 'index.html') : resolvedPath;
      const ext = path.extname(finalPath).toLowerCase();
      const body = await fsp.readFile(finalPath);

      res.writeHead(200, {
        'Content-Type': contentTypes[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(body);
    } catch (error) {
      res.writeHead(404);
      res.end('Not found');
    }
  });
};

const readHarnessStatus = async (page) => {
  return page.evaluate(() => window.liveRewindHarnessStatus);
};

const readHarnessLogs = async (page) => {
  return page.evaluate(() => window.liveRewindHarnessLogs || []);
};

const readReplayAudioState = async (page) => {
  return page.evaluate(() => {
    const replayAudio = document.getElementById('live-rewind-replay-audio');

    if (!(replayAudio instanceof HTMLAudioElement)) {
      return null;
    }

    return {
      paused: replayAudio.paused,
      currentTimeMs: replayAudio.currentTime * 1000,
      playbackRate: replayAudio.playbackRate,
    };
  });
};

const setSliderToFraction = async (page, fraction) => {
  await page.evaluate((nextFraction) => {
    const input = document.querySelector('[data-test="liveRewindSlider"]');
    if (!(input instanceof HTMLInputElement)) {
      throw new Error('Slider not found');
    }

    const min = Number(input.min);
    const max = Number(input.max);
    const value = String(Math.round(min + ((max - min) * nextFraction)));

    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }, fraction);
};

await ensureArtifactsDir();

const server = createStaticServer();
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));

const consoleLogs = [];
const result = {
  mode: harnessMode,
  browser: getExecutablePath(),
  screenshots: {},
  checkpoints: {},
  checks: {},
  consoleLogs,
  pageErrors: [],
  harnessLogs: [],
};
const resultPath = path.join(artifactsDir, 'result.json');

try {
  const browser = await chromium.launch({
    executablePath: result.browser,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const context = await browser.newContext({
    viewport: { width: 1600, height: 1100 },
  });
  const page = await context.newPage();

  page.on('console', (message) => {
    consoleLogs.push({
      type: message.type(),
      text: message.text(),
    });
  });
  page.on('pageerror', (error) => {
    result.pageErrors.push({
      message: error.message,
      stack: error.stack,
    });
  });

  try {
    await page.goto(`http://127.0.0.1:${port}/?harnessMode=${harnessMode}`, { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-test="harnessStartButton"]', { timeout: 30000 });
    await page.click('[data-test="harnessStartButton"]');

    if (harnessMode === 'off') {
      await page.waitForFunction(() => {
        return Boolean(window.liveRewindHarnessStatus?.started)
          && Number(window.liveRewindHarnessStatus?.pulses || 0) >= 2;
      }, null, { timeout: 15000 });
      await wait(1200);

      const offState = await page.evaluate(() => {
        const panel = document.querySelector('[data-test="liveRewindPanel"]');
        const slider = document.querySelector('[data-test="liveRewindSlider"]');
        const goLive = document.querySelector('[data-test="liveRewindGoLive"]');
        const rateButtons = document.querySelectorAll('[data-test^="liveRewindRate-"]');
        const modeBadge = document.querySelector('[data-test="liveRewindMode"]');
        const featureStatusText = document.querySelector('[data-test="harnessFeatureStatus"]')?.textContent?.trim() || '';
        const host = document.querySelector('[data-test="harnessActionsBarHost"]');
        const hostRect = host?.getBoundingClientRect();
        const fauxButtons = host?.querySelectorAll('div')?.length ?? 0;

        return {
          featureStatusText,
          panelVisible: Boolean(panel),
          sliderVisible: Boolean(slider),
          goLiveVisible: Boolean(goLive),
          modeBadgeVisible: Boolean(modeBadge),
          rateButtonCount: rateButtons.length,
          actionsBarHost: hostRect
            ? {
              width: hostRect.width,
              height: hostRect.height,
            }
            : null,
          hostChildDivCount: fauxButtons,
        };
      });

      result.checkpoints.off = {
        ...(await readHarnessStatus(page)),
        ...offState,
      };

      const offShot = path.join(artifactsDir, '01-off.png');
      await page.screenshot({ path: offShot, fullPage: true });
      result.screenshots.off = offShot;

      const consoleErrorCount = consoleLogs.filter((entry) => entry.type === 'error').length;
      result.checks = {
        panelHidden: offState.panelVisible === false,
        controlsHidden: offState.sliderVisible === false
          && offState.goLiveVisible === false
          && offState.rateButtonCount === 0
          && offState.modeBadgeVisible === false,
        noConsoleErrors: consoleErrorCount === 0,
        noPageErrors: result.pageErrors.length === 0,
        actionsBarLayoutPresent: Boolean(
          offState.actionsBarHost
          && offState.actionsBarHost.width > 0
          && offState.actionsBarHost.height > 0,
        ),
      };
    } else {
      await page.waitForFunction(() => {
        return (window.liveRewindHarnessStatus?.bufferMs || 0) >= 3500;
      }, null, { timeout: 20000 });

      result.checkpoints.initialBuffer = await readHarnessStatus(page);
      const liveShot = path.join(artifactsDir, '01-live.png');
      await page.screenshot({ path: liveShot, fullPage: true });
      result.screenshots.live = liveShot;

      await page.waitForFunction(() => {
        return (window.liveRewindHarnessStatus?.bufferMs || 0) >= 6000;
      }, null, { timeout: 20000 });
      result.checkpoints.grownBuffer = await readHarnessStatus(page);

      await setSliderToFraction(page, 0.35);
      await page.waitForFunction(() => {
        return window.liveRewindHarnessStatus?.mode === 'replaying'
          && window.liveRewindHarnessStatus?.replayPaused === false
          && (window.liveRewindHarnessStatus?.behindLiveMs || 0) > 1000;
      }, null, { timeout: 15000 });

      const replayBefore = await readHarnessStatus(page);
      await wait(1800);
      const replayAfter = await readHarnessStatus(page);
      result.checkpoints.replay = {
        before: replayBefore,
        after: replayAfter,
        replayDeltaMs: replayAfter.replayCurrentTimeMs - replayBefore.replayCurrentTimeMs,
      };
      const replayShot = path.join(artifactsDir, '02-replaying.png');
      await page.screenshot({ path: replayShot, fullPage: true });
      result.screenshots.replaying = replayShot;

      await page.click('[data-test="liveRewindRate-2"]');
      await page.waitForFunction(() => {
        return window.liveRewindHarnessStatus?.mode === 'catching-up'
          && Number(window.liveRewindHarnessStatus?.replayPlaybackRate || 0) === 2;
      }, null, { timeout: 10000 });

      const speedBefore = await readHarnessStatus(page);
      await wait(1200);
      const speedAfter = await readHarnessStatus(page);
      result.checkpoints.speed = {
        before: speedBefore,
        after: speedAfter,
        replayDeltaMs: speedAfter.replayCurrentTimeMs - speedBefore.replayCurrentTimeMs,
      };
      const catchupShot = path.join(artifactsDir, '03-catching-up.png');
      await page.screenshot({ path: catchupShot, fullPage: true });
      result.screenshots.catchingUp = catchupShot;

      await page.click('[data-test="liveRewindGoLive"]');
      await page.waitForFunction(() => {
        const replayAudio = document.getElementById('live-rewind-replay-audio');

        return window.liveRewindHarnessStatus?.mode === 'live'
          && window.liveRewindHarnessStatus?.behindLiveMs === 0
          && replayAudio instanceof HTMLAudioElement
          && replayAudio.paused === true;
      }, null, { timeout: 10000 });
      result.checkpoints.backToLive = {
        ...(await readHarnessStatus(page)),
        replayAudio: await readReplayAudioState(page),
      };
      const goLiveShot = path.join(artifactsDir, '04-back-live.png');
      await page.screenshot({ path: goLiveShot, fullPage: true });
      result.screenshots.backToLive = goLiveShot;

      const panelVisible = await page.locator('[data-test="liveRewindPanel"]').isVisible();
      const onLayout = await page.evaluate(() => {
        const host = document.querySelector('[data-test="harnessActionsBarHost"]');
        const hostRect = host?.getBoundingClientRect();

        return hostRect ? { width: hostRect.width, height: hostRect.height } : null;
      });
      result.checkpoints.layout = onLayout;
      const consoleErrorCount = consoleLogs.filter((entry) => entry.type === 'error').length;
      result.checks = {
        panelVisible,
        enteredLiveState: result.checkpoints.initialBuffer.mode === 'live',
        enteredReplaying: result.checkpoints.replay.before.mode === 'replaying',
        enteredCatchingUp: result.checkpoints.speed.before.mode === 'catching-up',
        backToLiveWorks: result.checkpoints.backToLive.mode === 'live'
          && result.checkpoints.backToLive.behindLiveMs === 0
          && result.checkpoints.backToLive.replayAudio?.paused === true,
        bufferGrows: result.checkpoints.grownBuffer.bufferMs > result.checkpoints.initialBuffer.bufferMs,
        noConsoleErrors: consoleErrorCount === 0,
        noPageErrors: result.pageErrors.length === 0,
        actionsBarLayoutPresent: Boolean(onLayout && onLayout.width > 0 && onLayout.height > 0),
      };
    }

    result.harnessLogs = await readHarnessLogs(page);
    result.pass = Object.values(result.checks).every(Boolean);
  } catch (error) {
    const failureShot = path.join(artifactsDir, 'failure.png');
    await page.screenshot({ path: failureShot, fullPage: true }).catch(() => {});
    result.screenshots.failure = failureShot;
    result.failure = {
      message: error.message,
      stack: error.stack,
      html: await page.content().catch(() => ''),
      title: await page.title().catch(() => ''),
      url: page.url(),
    };
    throw error;
  } finally {
    await browser.close();
  }
} catch (error) {
  result.unhandledError = {
    message: error.message,
    stack: error.stack,
  };
} finally {
  server.close();
  await fsp.writeFile(resultPath, JSON.stringify(result, null, 2));
}

console.log(JSON.stringify(result, null, 2));

if (result.unhandledError) {
  throw new Error(result.unhandledError.message);
}
