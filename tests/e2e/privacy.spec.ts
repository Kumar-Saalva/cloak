import { expect, test } from './fixtures';

test('the Meet page cannot get the room photo out of Cloak’s own frame', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  const answers = await meet.page.evaluate(async () => {
    const w = window as unknown as { __cloak: { cloak: { plateKey: string } } };
    const key = w.__cloak.cloak.plateKey;
    const { src } = document.querySelector<HTMLIFrameElement>('iframe[title="Cloak"]')!;
    const got: unknown[] = [];
    // The frame that Cloak opened, and one of the page's own; as Cloak speaks to it, and as older versions did.
    const mine = document.createElement('iframe');
    mine.src = src;
    await new Promise((r) => {
      mine.onload = r;
      document.body.append(mine);
    });
    for (const frame of [document.querySelector<HTMLIFrameElement>('iframe[title="Cloak"]')!, mine])
      for (const hello of [
        { type: 'cloak:ml-connect', secret: '' },
        { type: 'cloak:ml-connect', secret: true },
        'cloak:ml-connect',
      ]) {
        const { port1, port2 } = new MessageChannel();
        port1.onmessage = (e) => got.push(e.data);
        frame.contentWindow!.postMessage(hello, new URL(src).origin, [port2]);
        port1.postMessage({ id: 1, type: 'loadPlate', key });
      }
    await new Promise((r) => setTimeout(r, 2000));
    mine.remove();
    return { key, got };
  });
  expect(answers.key).toBeTruthy();
  expect(answers.got).toEqual([]);
  // The real connection is not disturbed by it.
  await meet.intent('vanish');
  await expect.poll(async () => (await meet.status())?.mode).toBe('full');
  expect(await meet.status()).toMatchObject({ bypassed: false, loaded: true });
});

test('nothing in Cloak’s own pages can reach the internet', async ({ meet }) => {
  const panel = await meet.panel('More');
  const blocked = await panel.evaluate(async () => {
    const seen = new Set<string>();
    document.addEventListener('securitypolicyviolation', (e) => seen.add(e.effectiveDirective));
    const url = 'https://example.invalid/';
    await fetch(url).catch(() => null);
    navigator.sendBeacon(url, 'x');
    for (const [tag, key] of [
      ['img', 'src'],
      ['video', 'src'],
      ['iframe', 'src'],
    ] as const) {
      const e = document.createElement(tag);
      e.setAttribute(key, url);
      document.body.append(e);
    }
    const form = Object.assign(document.createElement('form'), { action: url, method: 'post' });
    document.body.append(form);
    form.submit();
    await new Promise((r) => setTimeout(r, 500));
    return [...seen].sort();
  });
  expect(blocked).toEqual(['connect-src', 'form-action', 'frame-src', 'img-src', 'media-src']);
});

test('all of the user’s data can be deleted, also without a call', async ({ meet }) => {
  await meet.open();
  await meet.capture();
  await meet.settings({ fadeMs: 900, boardSounds: [{ id: 'x', name: 'mine' }] });
  const panel = await meet.panel('More');
  const left = (): Promise<unknown> =>
    panel.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((r) => {
        const q = indexedDB.open('cloak');
        q.onsuccess = () => r(q.result);
      });
      const count = (s: string): Promise<number> =>
        new Promise((r) => {
          const q = db.transaction(s).objectStore(s).count();
          q.onsuccess = () => r(q.result);
        });
      const n = [await count('plates'), await count('images')];
      db.close();
      return [...n, ((await chrome.storage.local.get('settings')).settings as object | undefined) ?? null];
    });
  await expect.poll(async () => ((await left()) as number[])[0]).toBe(1);
  await panel.getByRole('button', { name: 'Delete all my data' }).click();
  expect(((await left()) as number[])[0]).toBe(1);
  await panel.getByRole('button', { name: 'Really delete everything?' }).click();
  await expect(panel.getByText('Everything is deleted')).toBeAttached();
  await expect.poll(left).toEqual([0, 0, null]);
});

test('the "i" explains step by step what to do', async ({ meet }) => {
  const panel = await meet.panel('Vanish');
  const [first] = await panel.getByRole('button', { name: 'How to use it' }).all();
  await first!.click();
  const guide = panel.getByRole('dialog', { name: 'Capture the empty room' });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('listitem')).toHaveCount(5);
  await panel.screenshot({ path: 'test-results/guide.png' });
  await panel.keyboard.press('Escape');
  await expect(guide).toBeHidden();
  // Every one of them fits a narrow panel, and says something.
  await panel.setViewportSize({ width: 320, height: 640 });
  let seen = 0;
  for (const tab of ['Vanish', 'Scenes', 'Effects', 'Sound', 'Memes', 'Control', 'More']) {
    await panel.getByRole('tab', { name: tab }).click();
    await panel.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
    for (const button of await panel.getByRole('button', { name: 'How to use it' }).all()) {
      await button.click();
      const dialog = panel.getByRole('dialog');
      await expect(dialog.getByRole('listitem').first()).toBeVisible();
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
      seen++;
    }
  }
  expect(seen).toBeGreaterThan(20);
});
