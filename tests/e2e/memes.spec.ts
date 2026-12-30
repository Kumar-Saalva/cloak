import { zip } from '../../src/shared/zip';
import type { MemeTrigger } from '../../src/memes/match';
import { cloakCamera, expect, MIC, test, type Meet } from './fixtures';

const wait = (meet: Meet, ms: number): Promise<void> => meet.page.waitForTimeout(ms);
const both = { audio: { deviceId: { exact: MIC } }, video: cloakCamera() };
const last = async (meet: Meet): Promise<string> => {
  const m = (await meet.status())?.memes.last;
  return m ? `${m.name}/${m.who}` : '';
};
const emoji = (phrase: string, text: string): MemeTrigger => ({
  id: phrase,
  phrases: [phrase],
  aliases: [],
  popup: { type: 'emoji', text },
  enabled: true,
  sound: false,
});
/** Cloak comes without memes. */
const memeTriggers = [emoji('hot pie', '🥧'), emoji('gem', '💎')];
/** A pack with a square of one colour as its sticker, made like a friend's would be. */
async function pack(meet: Meet): Promise<Buffer> {
  const png = await meet.page.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    const g = c.getContext('2d')!;
    g.fillStyle = '#ff00ff';
    g.beginPath();
    g.arc(256, 256, 230, 0, 7);
    g.fill();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r));
    return [...new Uint8Array(await blob!.arrayBuffer())];
  });
  const triggers = [
    {
      id: 'madagascar',
      phrases: ['madagascar', 'timbuktu'],
      aliases: ['madagaskar'],
      popup: { type: 'image', file: 's.png' },
    },
  ];
  return Buffer.from(
    zip(
      new Map([
        ['triggers.json', new TextEncoder().encode(JSON.stringify({ version: 1, triggers }))],
        ['s.png', new Uint8Array(png)],
      ]),
    ),
  );
}
/** Where the sticker's colour is: share of the picture, and its middle. */
const magenta = (meet: Meet): Promise<{ area: number; x: number; y: number }> =>
  meet.page.evaluate(() => {
    const d = (window as unknown as { grab(): Uint8ClampedArray }).grab();
    let [n, x, y] = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4)
      if (d[i]! > 170 && d[i + 1]! < 90 && d[i + 2]! > 170) {
        n++;
        x += (i / 4) % 320;
        y += Math.floor(i / 4 / 320);
      }
    return { area: n / (d.length / 4), x: x / Math.max(1, n) / 320, y: y / Math.max(1, n) / 180 };
  });

test.describe('memes', () => {
  test.use({ footage: 'present.mjpeg' });

  test('my own words pop up at once, and only while Meme Mode is on', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ memeTriggers });
    await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
    await meet.say(0, 'hot pie', true);
    await wait(meet, 600);
    expect(await last(meet)).toBe('');

    await meet.page.keyboard.press('Alt+Shift+M');
    await expect.poll(() => meet.setting('memesEnabled')).toBe(true);
    await expect.poll(async () => (await meet.status())?.voice).toBe('listening');
    await wait(meet, 300);
    const start = Date.now();
    await meet.say(0, 'so hot pie', false);
    await expect.poll(() => meet.changed(), { intervals: [30], timeout: 5000 }).toBeGreaterThan(0.002);
    console.log('from word to first emoji', Date.now() - start, 'ms, including the measuring');
    expect(await last(meet)).toBe('hot pie/me');
    await wait(meet, 900);
    await meet.film('meme-emoji', 1200, 4, 960);
    // While a command key is held, words are commands.
    await wait(meet, 3500);
    await meet.command({ type: 'ptt', down: true });
    await meet.say(1, 'gem', true);
    await wait(meet, 500);
    expect(await last(meet)).toBe('hot pie/me');
    await meet.command({ type: 'ptt', down: false });
  });

  test('a sticker pack is imported in the panel, tested there, and keeps clear of the face', async ({
    meet,
  }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ memesEnabled: true });
    const panel = await meet.panel('Memes');
    await expect(panel.getByText(/^You have no memes yet/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Add meme' })).toBeVisible();
    await expect(panel.getByText('Do you have a sticker pack?')).toBeVisible();
    await panel
      .locator('input[type=file][accept=".zip"]')
      .first()
      .setInputFiles({ name: 'pack.zip', mimeType: 'application/zip', buffer: await pack(meet) });
    await expect(panel.getByText('Imported 1 memes.')).toBeVisible();
    await expect(panel.getByText('Do you have a sticker pack?')).toBeHidden();

    await panel.getByPlaceholder('Or type a phrase to test').fill('I love Madagascar');
    await panel.getByRole('button', { name: 'Test' }).click();
    await expect(panel.locator('mark')).toHaveText('madagascar');
    await expect(panel.getByText('set off by Me')).toBeVisible();
    await expect.poll(async () => (await magenta(meet)).area, { timeout: 5000 }).toBeGreaterThan(0.015);

    // A misheard word becomes an alias with one click.
    await meet.say(3, 'glad gas can', true);
    await panel.getByLabel('Teach a word to').selectOption({ label: 'madagascar' });
    await panel.getByRole('button', { name: 'Add “glad gas can” to “madagascar”' }).click();
    await expect
      .poll(async () => JSON.stringify(await meet.setting('memeTriggers')))
      .toContain('glad gas can');
    await panel.screenshot({ path: 'test-results/panel-memes.png', fullPage: true });
    await panel.close();
    await meet.page.bringToFront();

    await wait(meet, 3500);
    const spots: { area: number; x: number; y: number }[] = [];
    for (let i = 0; i < 5; i++) {
      await meet.say(10 + i, 'glad gas can', true);
      await wait(meet, 900);
      const at = await magenta(meet);
      spots.push(at);
      if (!i) await meet.film('meme-sticker', 60, 1, 960);
      await wait(meet, 2700);
    }
    console.log('stickers', spots);
    for (const { area } of spots) {
      // A disc 25 to 40% as high as the picture, less what lies over purple-ish things.
      expect(area).toBeGreaterThan(0.018);
      expect(area).toBeLessThan(0.08);
    }
  });

  test('a word is recorded with one click and one word, and can be undone', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ memeTriggers });
    const panel = await meet.panel('Memes');
    const stored = async (): Promise<string> => JSON.stringify((await meet.setting('memeTriggers')) ?? []);
    const start = async (): Promise<void> => {
      await panel.getByRole('button', { name: 'Record a word' }).click();
      await expect(panel.getByText(/^Say the word for/)).toBeVisible({ timeout: 8000 });
    };
    await panel.getByLabel('Teach a word to').selectOption({ label: '💎 gem' });
    // It switches Meme Mode on by itself.
    await start();
    expect(await meet.setting('memesEnabled')).toBe(true);
    await meet.say(0, 'big', false);
    await meet.say(0, 'big chungus', true);
    await expect(panel.getByText('Added. “big chungus” now also sets off “gem”.')).toBeVisible();
    await panel.screenshot({ path: 'test-results/panel-record.png', fullPage: true });
    await expect.poll(stored).toContain('big chungus');
    await expect(panel.getByRole('button', { name: 'Add “big chungus”' })).toBeHidden();
    // The time for speaking is over by then, and that must not matter any more.
    await wait(meet, 12_500);
    await expect(panel.getByText(/^Added/)).toBeVisible();
    await meet.say(1, 'you big chungus', true);
    await expect.poll(() => last(meet)).toBe('gem/me');

    await panel.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(stored).not.toContain('big chungus');

    // What was being said before the click is not the word, and neither is a whole sentence.
    await wait(meet, 500);
    await meet.say(2, 'so anyway', false);
    await start();
    await meet.say(2, 'so anyway I said', true);
    await meet.say(3, 'this is a very long sentence for one meme', true);
    await expect(panel.getByText(/That was a whole sentence/)).toBeVisible();
    // Another meme's words stay with it.
    await meet.say(4, 'ho t pie', true);
    await expect(panel.getByText(/already sets off “hot pie”/)).toBeVisible();
    expect(await stored()).not.toMatch(/anyway|sentence|ho t/);
    await start();
    await panel.getByRole('button', { name: 'Stop' }).click();
    await meet.say(5, 'too late', true);
    await wait(meet, 300);
    expect(await stored()).not.toContain('too late');
  });

  test('captions let others set memes off, unless only I may', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ memesEnabled: true, memeWho: 'call', memeTriggers });
    await expect.poll(async () => (await meet.status())?.memes.source).toBe('none');
    await meet.page.evaluate(() => {
      const region = document.createElement('div');
      region.setAttribute('aria-live', 'polite');
      const line = document.createElement('div');
      region.append(line);
      document.body.append(region);
      Object.assign(window, { caption: (t: string) => (line.textContent = t) });
    });
    const caption = async (t: string): Promise<void> => {
      await meet.page.evaluate((x) => (window as unknown as { caption(t: string): void }).caption(x), t);
      await wait(meet, 250);
    };
    for (const t of ['Ravi So', 'Ravi So we', 'Ravi So we are', 'Ravi So we are here']) await caption(t);
    await expect.poll(async () => (await meet.status())?.memes.source).toBe('captions');
    await caption('Ravi So we are here gem');
    await expect.poll(() => last(meet)).toBe('gem/call');
    await expect.poll(() => meet.changed(), { timeout: 4000 }).toBeGreaterThan(0.002);
    // The words of others are never commands.
    await caption('Ravi So we are here gem cloak vanish');
    await wait(meet, 500);
    expect((await meet.status())?.mode).toBe('none');

    await meet.settings({ memeWho: 'me' });
    await wait(meet, 300);
    await caption('Ravi hot pie');
    await wait(meet, 500);
    expect(await last(meet)).toBe('gem/call');
    expect((await meet.status())?.memes.source).toBe('off');
  });

  test('without captions, the sound of the call is recognised on this computer', async ({ meet }) => {
    await meet.fakeSpeech();
    await meet.open(both);
    await meet.loaded();
    await meet.settings({ memesEnabled: true, memeWho: 'call', memeTriggers });
    // A real connection inside the page, as if somebody else were speaking.
    await meet.page.evaluate(async () => {
      const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
      a.onicecandidate = (e) => void b.addIceCandidate(e.candidate ?? undefined);
      b.onicecandidate = (e) => void a.addIceCandidate(e.candidate ?? undefined);
      const ctx = new AudioContext();
      const tone = ctx.createOscillator();
      const out = ctx.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      for (const t of out.stream.getTracks()) a.addTrack(t, out.stream);
      await a.setLocalDescription();
      await b.setRemoteDescription(a.localDescription!);
      await b.setLocalDescription();
      await a.setRemoteDescription(b.localDescription!);
      Object.assign(window, { pcs: [a, b] });
    });
    await expect.poll(async () => (await meet.status())?.memes.source, { timeout: 8000 }).toBe('audio');
    await meet.say(0, 'gem', false);
    await expect.poll(() => last(meet)).toBe('gem/call');
    await meet.say(1, 'cloak vanish', true);
    await wait(meet, 500);
    expect((await meet.status())?.mode).toBe('none');
    await meet.settings({ memesEnabled: false });
    await expect.poll(async () => (await meet.status())?.memes.source).toBe('off');
  });
});

test('the panel shows and controls effects', async ({ meet }) => {
  await meet.open();
  await meet.loaded();
  const panel = await meet.panel('Scenes');
  const mist = panel.getByRole('button', { name: 'Fog', exact: true });
  await expect(mist).toBeEnabled();
  await mist.click();
  await expect(mist).toHaveAttribute('aria-pressed', 'true');
  await panel.locator('.params select').first().selectOption('behind');
  await expect
    .poll(async () => JSON.stringify(await meet.setting('effectParams')))
    .toBe('{"fog":{"where":"behind"}}');
  await panel.getByPlaceholder('Name for what is on now').fill('Misty');
  await panel.getByRole('button', { name: 'Save', exact: true }).click();
  await panel.getByRole('button', { name: 'Clear weather' }).click();
  await expect(mist).toHaveAttribute('aria-pressed', 'false');
  await panel.getByRole('button', { name: 'Misty', exact: true }).click();
  await expect(mist).toHaveAttribute('aria-pressed', 'true');
  await panel.getByRole('tab', { name: 'Effects' }).click();
  await panel.getByRole('button', { name: 'Clear all' }).click();
  await panel.getByRole('tab', { name: 'Scenes' }).click();
  await expect(mist).toHaveAttribute('aria-pressed', 'false');
  await panel.screenshot({ path: 'test-results/panel-effects.png', fullPage: true });
});
