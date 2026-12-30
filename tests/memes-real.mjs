// Memes with real speech: installed Chrome, the e2e build, spoken phrases as the microphone, Chrome's
// on-device recogniser, and your own meme pack. The normal suite uses a pretend
// recogniser that never mishears. Opens a window. The recording,
// tests/fixtures/memes.wav, has each of SAID, some of them twice or inside a sentence; it is not in git.
// usage: node tests/memes-real.mjs <profile dir> [build dir] [port]
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [, , profile, build = '.output/chrome-mv3-e2e', port = '9377'] = process.argv;
/** What only the private pack knows. The recording says its first phrases too, in the order of the pack. */
const PACK = existsSync('stickers/custom/triggers.json')
  ? JSON.parse(readFileSync('stickers/custom/triggers.json', 'utf8')).triggers.map((t) => t.phrases[0])
  : [];
if (!PACK.length || !existsSync('cloak-stickers.zip')) {
  console.error('Cloak comes without memes. Make a pack first: see "Meme Mode" in docs/guide.md.');
  process.exit(1);
}
const SAID = [...new Set(PACK)];
// A Chrome that is still closing would take the new window over, with its own recording.
while (await fetch(`http://127.0.0.1:${port}/json/version`).catch(() => null))
  await new Promise((r) => setTimeout(r, 300));
await new Promise((r) => setTimeout(r, 3000));
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  `--user-data-dir=${path.resolve(profile)}`,
  `--remote-debugging-port=${port}`,
  '--enable-unsafe-extension-debugging',
  '--no-first-run',
  '--no-default-browser-check',
  '--use-fake-ui-for-media-stream',
  '--use-fake-device-for-media-stream',
  `--use-file-for-fake-audio-capture=${path.resolve('tests/fixtures/memes.wav')}%noloop`,
  `--use-file-for-fake-video-capture=${path.resolve('tests/fixtures/present.mjpeg')}`,
  '--window-size=900,700',
  'about:blank',
]);
let browser;
for (let i = 0; i < 40 && !browser; i++) {
  await new Promise((r) => setTimeout(r, 300));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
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
}, 110000);
try {
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve(build) });
  const ctx = browser.contexts()[0];
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate(() => chrome.storage.local.set({ settings: { onboarded: true, memesEnabled: true } }));
  await panel.reload();
  await panel.getByRole('tab', { name: 'Memes' }).click();
  await panel.locator('input[type=file][accept=".zip"]').first().setInputFiles('cloak-stickers.zip');
  await panel.getByText(/Imported \d+ memes/).waitFor();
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
    const c = window.__cloak.cloak;
    window.popped = [];
    const add = c.memes.add.bind(c.memes);
    c.memes.add = (t, now) => {
      const ok = add(t, now);
      if (ok) window.popped.push(t.phrases[0]);
      return ok;
    };
    document.querySelector('video').srcObject = await navigator.mediaDevices.getUserMedia({
      video: { deviceId: { exact: 'c10a'.repeat(16) } },
    });
  });
  const voice = () => page.evaluate(() => window.__cloak.cloak.voiceState.join(' '));
  const begun = Date.now();
  while (!(await voice()).startsWith('listening')) {
    if (Date.now() - begun > 60000) throw new Error(`voice: ${await voice()}`);
    await page.waitForTimeout(200);
  }
  console.log('listening after', Date.now() - begun, 'ms');
  await page.waitForTimeout(37000);
  const popped = await page.evaluate(() => window.popped);
  await panel.bringToFront();
  await panel.waitForTimeout(500);
  console.log('panel says:', await panel.locator('.state').allInnerTexts());
  console.log('heard:', await panel.locator('.heard p').allInnerTexts());
  console.log('said  ', SAID.join(', '));
  console.log('popped', popped.join(', ') || 'nothing');
  await quit([...new Set(popped)].sort().join() === [...SAID].sort().join() ? 0 : 1);
} catch (e) {
  console.log('FAILED', String(e).slice(0, 400));
  await quit(1);
}
