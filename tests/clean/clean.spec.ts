import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cloakCamera, expect, MIC, test as base, type TestWindow } from '../e2e/fixtures';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const folder = mkdtempSync(path.join(tmpdir(), 'cloak-clean-'));

const test = base;
const NET_LOG = path.resolve('test-results/clean-net.json');
test.use({ extension: folder, footage: 'walk.mjpeg', flags: [`--log-net-log=${NET_LOG}`] });
test.beforeAll(() => {
  // Windows and macOS have a tar that reads zip files; the one of Git Bash does not.
  const tar = process.platform === 'win32' ? 'C:/Windows/System32/tar.exe' : 'tar';
  execFileSync(tar, ['-xf', path.resolve(`.output/cloak-${version}-chrome.zip`), '-C', folder]);
});
test.afterAll(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));

test('a new user gets from the zip file to vanishing, and nothing leaves the computer', async ({ meet }) => {
  const { context, page } = meet;
  const files = readdirSync(folder, { recursive: true }).map(String);
  // Photos of real people must never be in a release.
  expect(files.filter((f) => /sticker|\.map$|\.ts$/i.test(f))).toEqual([]);
  expect(files.filter((f) => f.endsWith('.vrm'))).toHaveLength(20);
  expect(files.filter((f) => /wall\./.test(f)).length).toBeGreaterThan(2);
  // What only the tests have.
  expect(await page.evaluate(() => '__cloak' in window)).toBe(false);

  // The panel opens by itself.
  await expect.poll(() => context.pages().some((p) => p.url().endsWith('/sidepanel.html'))).toBe(true);
  const panel = context.pages().find((p) => p.url().endsWith('/sidepanel.html'))!;
  const next = panel.getByRole('button', { name: /^Next/ });
  await expect(panel.getByRole('heading', { name: 'How Cloak works' })).toBeVisible();
  await next.click();
  await page.bringToFront();
  const opened = await meet.open({ video: cloakCamera(), audio: { deviceId: { exact: MIC } } });
  expect(opened.label).toMatch(/^Cloak/);
  await expect(panel.getByText('Cloak Camera is on')).toBeVisible();
  await expect(panel.getByText('Cloak Mic is on')).toBeVisible();
  await next.click();
  await meet.loaded();
  await panel.getByRole('button', { name: 'Capture room' }).click();
  await expect(panel.getByText('The room is saved')).toBeVisible({ timeout: 25_000 });
  for (let i = 0; i < 3; i++) await next.click();
  await meet.drawRoom();
  // The person walks in and out of the picture.
  await expect.poll(async () => (await meet.visible()).area, { timeout: 15_000 }).toBeGreaterThan(0.05);
  await panel.getByRole('button', { name: 'Vanish' }).click();
  await expect(panel.getByText('It works')).toBeVisible();
  await panel.getByRole('button', { name: 'Finish' }).click();
  await expect(panel.getByRole('tab')).toHaveCount(7);
  await page.waitForTimeout(1500);
  const max = await page.evaluate(async () => {
    // The drawing and the camera differ a little in colour, so only clear differences count.
    const w = window as unknown as TestWindow;
    let most = 0;
    for (let n = 0; n < 200; n++) {
      const now = w.grab();
      let off = 0;
      for (let i = 0; i < now.length; i += 4)
        if (Math.max(...[0, 1, 2].map((k) => Math.abs(now[i + k]! - w.room[i + k]!))) > 32) off++;
      most = Math.max(most, off / (now.length / 4));
      await new Promise((r) => setTimeout(r, 50));
    }
    return most;
  });
  console.log('vanished, most of the person seen in 10 s:', max.toFixed(4));
  expect(max).toBeLessThan(0.02);

  // Use everything that loads something of its own.
  for (const i of ['return', 'on:avatar', 'on:captions', 'voice:hall', 'sound:applause', 'on:emoji'] as const)
    await meet.intent(i);
  await expect.poll(async () => (await meet.status())?.effects).toContain('avatar');
  await page.waitForTimeout(4000);
  expect(await meet.status()).toMatchObject({ bypassed: false, voiceFx: 'hall' });
  await page.screenshot({ path: 'test-results/clean.png' });

  // Chrome's own log has every request that reached the network, from pages, frames and all workers.
  const id = new URL(panel.url()).host;
  // Proof that the log works: one request on purpose, to an address that cannot exist.
  const CONTROL = 'https://control.invalid/';
  await page.evaluate((url) => fetch(url).catch(() => null), CONTROL);
  await context.close();
  interface Log {
    constants: { logEventTypes: Record<string, number> };
    events: { type: number; params?: { url?: string; initiator?: string } }[];
  }
  const log = JSON.parse(readFileSync(NET_LOG, 'utf8')) as Log;
  const start = log.constants.logEventTypes.URL_REQUEST_START_JOB;
  const sent = log.events.filter((e) => e.type === start && e.params?.url).map((e) => e.params!);
  const ours = sent.filter(
    (r) => /^https:\/\/meet\.google\.com/.test(r.initiator ?? '') || r.initiator?.includes(id),
  );
  console.log(sent.length, 'requests by Chrome itself,', ours.length, 'by Cloak or the page');
  for (const r of sent) console.log('  ', r.initiator, new URL(r.url!).host);
  expect(start).toBeDefined();
  expect([...new Set(ours.map((r) => r.url))]).toEqual([CONTROL]);
});
