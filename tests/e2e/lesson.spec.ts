import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { noise, RATE, rng, wav } from '../snap-sample';
import { cloakCamera, expect, MIC, test, type Meet } from './fixtures';

const mode = async (meet: Meet): Promise<string | undefined> => (await meet.status())?.mode;

test.describe('teaching a snap', () => {
  const sound = 'test-results/lesson.wav';
  test.use({ sound, footage: 'seated.mjpeg' });
  test.beforeAll(async () => {
    const r = rng(3);
    const file = await readFile('tests/fixtures/snap.wav');
    const from = file.indexOf('data') + 8;
    // A real snap every 1.5 s, for ever.
    const s = new Float32Array(RATE * 1.5).map(() => noise(r) * 0.002);
    for (let i = 0; from + i * 2 + 1 < file.length; i++)
      s[RATE * 0.5 + i] = (s[RATE * 0.5 + i] ?? 0) + file.readInt16LE(from + i * 2) / 32768;
    await mkdir('test-results', { recursive: true });
    await writeFile(sound, wav(s));
  });

  test('goes through both steps without setting anything off, and its result is used', async ({ meet }) => {
    test.setTimeout(120_000);
    await meet.settings({ snapEnabled: true, snapLine: false });
    await meet.open({ audio: { deviceId: { exact: MIC } }, video: cloakCamera() });
    await meet.loaded();
    await expect.poll(() => mode(meet), { timeout: 40_000 }).toBe('full');

    const panel = await meet.panel('Control');
    await panel.getByRole('button', { name: 'Start' }).click();
    await expect(panel.getByText('Step 1 of 2')).toBeVisible();
    const during = await mode(meet);
    await expect(panel.getByText('Heard 3 of 5')).toBeVisible({ timeout: 10_000 });
    await expect(panel.getByText('Step 2 of 2')).toBeVisible({ timeout: 10_000 });
    await panel.screenshot({ path: 'test-results/panel-lesson.png', fullPage: true });
    // The same snaps go on, as "other noises" now, so there is nothing to be learned from this.
    await expect(panel.getByText('Nothing changed. Cloak heard 5 of your 5 snaps')).toBeVisible({
      timeout: 30_000,
    });
    await expect(panel.getByText(/Other noises taken for a snap: 1\d before/)).toBeVisible();
    expect(await meet.setting('snapTaught')).toBeUndefined();
    // Until the lesson was over, no snap did anything.
    const states: (string | undefined)[] = [during];
    await expect
      .poll(async () => states.push(await mode(meet)) && new Set(states).size, { timeout: 8000 })
      .toBe(2);

    // Weights that take nothing for a snap show that the user's own ones are used.
    const general = JSON.parse(await readFile('src/ml/snap-weights.json', 'utf8')) as {
      bias: number;
      labels: Record<string, number>;
      shape: [number, number][];
    };
    await meet.settings({
      snapTaught: {
        base: general.bias,
        labels: Object.values(general.labels),
        shape: general.shape.map(([, w]) => w),
        bias: -50,
      },
    });
    await meet.page.waitForTimeout(1500);
    const quiet = await mode(meet);
    for (let i = 0; i < 10; i++) {
      await meet.page.waitForTimeout(500);
      expect(await mode(meet)).toBe(quiet);
    }
    await panel.getByRole('button', { name: 'Forget my snap' }).click();
    await expect.poll(() => mode(meet), { timeout: 8000 }).not.toBe(quiet);
  });
});
