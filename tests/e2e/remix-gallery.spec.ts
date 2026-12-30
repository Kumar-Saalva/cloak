import type { Page } from '@playwright/test';
import type { RemixAsk } from '../../src/effects/pixel-remix/session';
import { expect, test, type Meet } from './fixtures';

const USER = [0.3, 0.3, 0.7, 1];
const HEAD = [0.4, 0.1, 0.6, 0.5];
const CHEST = [0.35, 0.8, 0.65, 1];

/** Notes the pictures that the solver was asked for, and whether each answer uses every cell once. */
const watch = (meet: Meet): Promise<void> =>
  meet.page.evaluate(() => {
    type Ask = (type: string, payload: { ask: RemixAsk; picture: string }, ...rest: unknown[]) => unknown;
    const w = window as unknown as {
      __cloak: { cloak: { ml: { request: Ask } } };
      seen: { pictures: string[]; wrong: number; sizes: number[]; own: boolean; at: number };
    };
    const { ml } = w.__cloak.cloak;
    const real = ml.request.bind(ml);
    w.seen = { pictures: [], wrong: 0, sizes: [], own: false, at: 0 };
    ml.request = async (type, payload, ...rest) => {
      if (type === 'remixPicture') w.seen.pictures.push(payload.picture);
      if (type !== 'remix') return real(type, payload, ...rest);
      const { cells, size, place } = payload.ask;
      if (place) [w.seen.own, w.seen.at] = [place.own === true, performance.now()];
      w.seen.sizes.push(size);
      const user = Array.from({ length: size * size }, (_, i) => cells[i * 4 + 3]! > 127);
      const answer = (await real(type, payload, ...rest)) as { from: Uint16Array };
      const used = [...answer.from].filter((s) => s < user.length);
      if (used.length !== user.filter(Boolean).length || new Set(used).size !== used.length) w.seen.wrong++;
      if (used.some((s) => !user[s])) w.seen.wrong++;
      return answer;
    };
  });
const seen = (meet: Meet): Promise<{ pictures: string[]; wrong: number; sizes: number[]; own: boolean }> =>
  meet.page.evaluate(() => (window as unknown as { seen: never }).seen);
const picture = async (meet: Meet): Promise<unknown> =>
  ((await meet.setting('effectParams')) as Record<string, { picture?: string }> | undefined)?.remix?.picture;
/** The gallery, without the effect being on. */
const gallery = async (meet: Meet): Promise<Page> => {
  const panel = await meet.panel('Effects');
  await panel.getByRole('searchbox', { name: 'Search effects' }).fill('pixel remix');
  await panel.getByLabel('Settings for').first().selectOption('remix');
  return panel;
};

test('a picture is added, cut out, named, used and deleted', async ({ meet }) => {
  const panel = await gallery(meet);
  const names = panel.getByRole('radiogroup', { name: 'Picture for Pixel Remix' }).getByRole('radio');
  await expect(names).toHaveCount(5);
  await expect(panel.getByRole('radio', { name: 'Obama' })).toBeChecked();

  const add = panel.getByLabel('Add a picture for Pixel Remix');
  await add.setInputFiles({ name: 'x.txt', mimeType: 'text/plain', buffer: Buffer.from('no') });
  await expect(panel.getByRole('alert')).toContainText('PNG, JPG or WebP');
  await add.setInputFiles('assets/remix/obama.jpg');
  await expect(panel.getByText('A close-up of the face')).toBeVisible({ timeout: 40_000 });
  await expect(panel.getByText("don't use this to impersonate")).toBeVisible();
  const box = panel.getByRole('group', { name: /Part of the picture/ });
  // Around the face, not all of it.
  const [part, all] = [await box.boundingBox(), await panel.getByAltText('What you chose').boundingBox()];
  expect(part!.width).toBeLessThan(all!.width * 0.9);
  await panel.screenshot({ path: 'test-results/remix-crop.png' });
  // Moved by hand, it is cut out again.
  const before = await panel.getByAltText('How it will be used').getAttribute('src');
  await box.focus();
  for (let i = 0; i < 3; i++) await box.press('ArrowRight');
  await expect
    .poll(() => panel.getByAltText('How it will be used').getAttribute('src'), { timeout: 20_000 })
    .not.toBe(before);
  await panel.getByLabel('Name, to say it').fill('My hero');
  await panel.getByRole('button', { name: 'Add to gallery' }).click();
  await expect(names).toHaveCount(6);
  await expect(panel.getByRole('radio', { name: 'My hero' })).toBeChecked();
  const [own] = (await meet.setting('remixPictures')) as { id: string; name: string }[];
  expect(own!.name).toBe('My hero');
  expect(await picture(meet)).toBe(own!.id);

  // Dropped on the panel. A drawing has nobody in it, so all of it counts.
  await panel.evaluate(async () => {
    const c = document.createElement('canvas');
    [c.width, c.height] = [300, 200];
    const g = c.getContext('2d')!;
    g.fillStyle = '#d02020';
    g.fillRect(100, 40, 120, 120);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r));
    const files = new DataTransfer();
    files.items.add(new File([blob!], 'red-square.png', { type: 'image/png' }));
    const at = document.querySelector('.drop')!;
    at.dispatchEvent(new DragEvent('drop', { dataTransfer: files, bubbles: true, cancelable: true }));
  });
  await expect(panel.getByText('This part will be used.')).toBeVisible({ timeout: 40_000 });
  await expect(panel.getByLabel('Name, to say it')).toHaveValue('red square');
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(names).toHaveCount(6);
  await panel.screenshot({ path: 'test-results/remix-gallery.png', fullPage: true });

  await panel.getByRole('button', { name: 'Delete' }).click();
  await expect(names).toHaveCount(5);
  await expect(panel.getByRole('radio', { name: 'Obama' })).toBeChecked();
  expect(await picture(meet)).toBe('obama');
});

test.describe('on video', () => {
  test.use({ footage: 'present.mjpeg' });

  test('the cells go from one picture to the next, and out again on demand', async ({ meet }) => {
    await meet.open();
    await meet.loaded();
    await meet.settings({ gestureEnabled: false });
    await watch(meet);
    // A picture of the user's own, stored by the panel and read by the frame in Meet.
    const panel = await gallery(meet);
    await panel.getByLabel('Add a picture for Pixel Remix').setInputFiles('assets/remix/obama.jpg');
    await panel.getByRole('button', { name: 'Add to gallery' }).click({ timeout: 40_000 });
    await expect(panel.getByRole('radio', { name: 'obama', exact: true })).toBeChecked();
    const id = (await picture(meet)) as string;
    await panel.close();
    await meet.page.bringToFront();

    await meet.intent('on:remix');
    await expect.poll(() => meet.changed(USER), { timeout: 15_000, intervals: [150] }).toBeGreaterThan(0.2);
    expect((await seen(meet)).pictures).toEqual([id]);
    await meet.page.waitForTimeout(3500);
    await meet.intent('on:remix=cat');
    await meet.film('remix-change', 3000, 12, 480);
    await expect.poll(() => picture(meet)).toBe('cat');
    await expect.poll(async () => (await seen(meet)).pictures.at(-1)).toBe('cat');
    await meet.intent('on:remix=next');
    await expect.poll(async () => (await seen(meet)).pictures.at(-1), { timeout: 10_000 }).toBe('skull');
    await expect.poll(() => picture(meet)).toBe('skull');
    await meet.page.waitForTimeout(4000);
    await meet.film('remix-skull', 100, 1, 960);
    await meet.intent('on:remix=again');
    await meet.film('remix-again', 3500, 12, 480);
    await meet.page.waitForTimeout(500);
    expect(await meet.changed(USER)).toBeGreaterThan(0.2);

    // Another size, style and strength while it is on.
    await meet.settings({
      effectParams: { remix: { picture: 'skull', cells: '128', style: 'dots', strong: 0.8, tint: 20 } },
    });
    await expect.poll(async () => (await seen(meet)).sizes.at(-1), { timeout: 10_000 }).toBe(128);
    await meet.page.waitForTimeout(5000);
    await meet.film('remix-dots', 100, 1, 960);
    await meet.settings({ effectParams: { remix: { picture: 'smiley', cells: '64', style: 'raw' } } });
    await expect.poll(async () => (await seen(meet)).sizes.at(-1), { timeout: 10_000 }).toBe(64);
    await meet.page.waitForTimeout(5000);
    await meet.film('remix-raw', 100, 1, 960);
    expect(await meet.changed(USER)).toBeGreaterThan(0.2);
    expect(await meet.changed([0, 0, 0.25, 0.5])).toBeLessThan(0.002);

    await meet.intent('off:remix');
    await expect.poll(() => meet.changed(USER), { timeout: 8000 }).toBeLessThan(0.02);
    const { wrong, pictures } = await seen(meet);
    expect(wrong).toBe(0);
    expect(pictures).toContain('smiley');
    expect((await meet.status())?.bypassed).toBe(false);
  });

  test('without the room only the head changes, until the room is known', async ({ meet }) => {
    await meet.settings({ progressive: false, gestureEnabled: false });
    await meet.open();
    await meet.loaded();
    await watch(meet);
    const effects = async (): Promise<unknown> => (await meet.status())?.effects;
    await meet.intent('on:remix');
    await expect.poll(effects).toEqual(['remixhead']);
    await expect.poll(() => meet.changed(HEAD), { timeout: 15_000, intervals: [150] }).toBeGreaterThan(0.15);
    await meet.page.waitForTimeout(2500);
    await meet.film('remix-head', 1500, 4, 640);
    expect((await seen(meet)).own).toBe(true);
    // Everything else is the camera's.
    expect(await meet.changed(CHEST)).toBeLessThan(0.01);
    expect(await meet.changed([0, 0, 0.3, 1])).toBeLessThan(0.002);
    expect(await meet.changed([0.7, 0, 1, 1])).toBeLessThan(0.002);

    await meet.settings({ progressive: true, gestureEnabled: false });
    await expect.poll(effects, { timeout: 5000 }).toEqual(['remix']);
    await expect.poll(async () => (await seen(meet)).own, { timeout: 10_000 }).toBe(false);
    await meet.intent('on:remixhead');
    await expect.poll(effects).toEqual(['remixhead']);
    await meet.page.waitForTimeout(1500);
    // Chosen by the user, it stays.
    expect(await effects()).toEqual(['remixhead']);
    await meet.intent('off:remix');
    await expect.poll(effects).toEqual([]);
    expect((await seen(meet)).wrong).toBe(0);
  });
});
