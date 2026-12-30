// Real speech end to end: installed Chrome, the e2e build, a recording as the microphone, Chrome's
// on-device recogniser. Opens a window; not part of the normal suite because it downloads the speech
// pack into its own profile. usage: node tests/voice-real.mjs <profile dir>
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import path from 'node:path';

const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  `--user-data-dir=${path.resolve(process.argv[2])}`,
  '--remote-debugging-port=9377',
  '--enable-unsafe-extension-debugging',
  '--no-first-run',
  '--no-default-browser-check',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${path.resolve('tests/fixtures/speech.wav')}`,
  `--use-file-for-fake-video-capture=${path.resolve('tests/fixtures/walk.mjpeg')}`,
  '--window-size=900,700',
  'about:blank',
]);
let browser;
for (let i = 0; i < 40 && !browser; i++) {
  await new Promise((r) => setTimeout(r, 300));
  browser = await chromium.connectOverCDP('http://127.0.0.1:9377').catch(() => null);
}
const cdp = await browser.newBrowserCDPSession();
const quit = async (code) => {
  await cdp.send('Browser.close').catch(() => {});
  chrome.kill();
  process.exit(code);
};
setTimeout(() => {
  console.log('deadline');
  void quit(1);
}, 95000);
try {
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve('.output/chrome-mv3-e2e') });
  console.log('extension', id);
  const ctx = browser.contexts()[0];
  const page = await ctx.newPage();
  await page.route('https://meet.google.com/**', (r) =>
    r.fulfill({
      contentType: 'text/html',
      headers: { 'content-security-policy': "require-trusted-types-for 'script'" },
      body: '<video autoplay muted playsinline></video>',
    }),
  );
  await page.goto('https://meet.google.com/voice');
  await page.mouse.click(300, 400);
  await page.evaluate(async () => {
    document.querySelector('video').srcObject = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: 'c10a'.repeat(16) } },
      audio: { deviceId: { exact: 'c10b'.repeat(16) } },
    });
  });
  const state = () =>
    page.evaluate(() => {
      const c = window.__cloak.cloak;
      return { voice: c.voiceState.join(' '), mode: c.mode, plate: !!c.plate, ml: c.ml.ready, ptt: c.ptt };
    });
  const until = async (label, ok, ms) => {
    const t = Date.now();
    for (;;) {
      const s = await state();
      if (ok(s)) {
        console.log(label, `${Date.now() - t} ms`, JSON.stringify(s));
        return;
      }
      if (Date.now() - t > ms) throw new Error(`${label}: ${JSON.stringify(s)}`);
      await page.waitForTimeout(50);
    }
  };
  await until('models ready', (s) => s.ml, 20000);
  console.log('voice at start:', (await state()).voice);
  if (!(await state()).voice.startsWith('listening')) {
    await page.keyboard.press('Alt+KeyV');
    await until('pack installed by Alt+V', (s) => s.voice.startsWith('listening'), 60000);
  }
  await page.evaluate(() =>
    window.__cloak.cloak.command({ type: 'intent', intent: 'capture', source: 'ui' }),
  );
  await until('room captured', (s) => s.plate, 25000);
  await page.keyboard.down('Alt');
  await page.keyboard.down('KeyV');
  await until('key held', (s) => s.ptt, 1000);
  await until('spoken "vanish" worked', (s) => s.mode === 'full', 7900).catch(async () => {
    await page.keyboard.up('KeyV');
    await page.keyboard.up('Alt');
    await page.keyboard.down('Alt');
    await page.keyboard.down('KeyV');
    await until('spoken "vanish" worked (second hold)', (s) => s.mode === 'full', 7900);
  });
  await page.keyboard.up('KeyV');
  await page.keyboard.up('Alt');
  await until('key released', (s) => !s.ptt, 1000);
  await quit(0);
} catch (e) {
  console.log('FAILED', String(e).slice(0, 400));
  await quit(1);
}
