import { cloakCamera, expect, test } from '../e2e/fixtures';

test.use({ stub: false });

test('works on the real Meet device-check page', async ({ meet }) => {
  await meet.page.goto('https://meet.google.com/device-check', { waitUntil: 'domcontentloaded' });
  await meet.page.mouse.click(600, 700);
  const label = await meet.page.evaluate(async (video) => {
    const s = await navigator.mediaDevices.getUserMedia({ video });
    const v = document.createElement('video');
    v.muted = true;
    v.srcObject = s;
    await v.play();
    return s.getVideoTracks()[0]?.label;
  }, cloakCamera());
  expect(label).toBe('Cloak Camera');
  await meet.capture();
  await meet.intent('vanish');
  await meet.page.waitForTimeout(3000);
  const status = await meet.status();
  console.log({ fps: status?.fps, ms: status?.frameMs, mode: status?.mode });
  expect(status).toMatchObject({ mode: 'full', bypassed: false });
  // Whether Meet's own menus list the virtual device.
  console.log('Meet mentions Cloak Camera:', (await meet.page.content()).includes('Cloak Camera'));
  await meet.page.screenshot({ path: 'test-results/device-check.png' });
});
