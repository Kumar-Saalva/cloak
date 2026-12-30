// Builds the test footage: cuts the person out of a MediaPipe sample photo, then has ffmpeg walk
// them through a synthetic room. Output is git-ignored. Needs ffmpeg and `pnpm assets` first.
import { chromium } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { access, readFile, writeFile } from 'node:fs/promises';

const DIR = 'tests/fixtures';
const WASM = 'node_modules/@mediapipe/tasks-vision/wasm';
const exists = (f) =>
  access(f).then(
    () => true,
    () => false,
  );
for (const name of ['portrait.jpg', 'victory.jpg']) {
  if (await exists(`${DIR}/${name}`)) continue;
  const res = await fetch(`https://storage.googleapis.com/mediapipe-assets/${name}`);
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  await writeFile(`${DIR}/${name}`, new Uint8Array(await res.arrayBuffer()));
}

const browser = await chromium.launch();
const page = await browser.newPage();
const files = {
  '/': ['text/html', Buffer.from('<body></body>')],
  '/mp.mjs': ['text/javascript', await readFile('node_modules/@mediapipe/tasks-vision/vision_bundle.mjs')],
  '/portrait.jpg': ['image/jpeg', await readFile(`${DIR}/portrait.jpg`)],
  '/w.js': ['text/javascript', await readFile(`${WASM}/vision_wasm_internal.js`)],
  '/w.wasm': ['application/wasm', await readFile(`${WASM}/vision_wasm_internal.wasm`)],
  '/m.tflite': [
    'application/octet-stream',
    await readFile('public/models/selfie_segmenter_landscape.tflite'),
  ],
};
await page.route('https://fixtures.test/**', (r) => {
  const [contentType, body] = files[new URL(r.request().url()).pathname] ?? ['text/plain', ''];
  return r.fulfill({ contentType, body });
});
await page.goto('https://fixtures.test/');
const png = await page.evaluate(async () => {
  const { ImageSegmenter } = await import('/mp.mjs');
  const seg = await ImageSegmenter.createFromOptions(
    { wasmLoaderPath: '/w.js', wasmBinaryPath: '/w.wasm' },
    { baseOptions: { modelAssetPath: '/m.tflite' }, outputConfidenceMasks: true, outputCategoryMask: false },
  );
  const img = await createImageBitmap(await (await fetch('/portrait.jpg')).blob());
  const c = new OffscreenCanvas(img.width, img.height);
  const g = c.getContext('2d');
  g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height);
  const mask = seg.segment(img).confidenceMasks[0].getAsFloat32Array();
  for (let i = 0; i < mask.length; i++) data.data[i * 4 + 3] = mask[i] > 0.6 ? 255 : 0;
  g.putImageData(data, 0, 0);
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
});
await browser.close();
await writeFile(`${DIR}/cutout.png`, Buffer.from(png, 'base64'));

const ff = (...args) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: DIR });
const mjpeg = ['-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', '3'];
// Real recordings from FSD50K, both CC0: a finger snap, and a clink of dishes that sounds as sudden.
for (const [name, clip] of [
  ['snap', 'dev/319812'],
  ['clink', 'eval/35837'],
])
  ff(
    '-i',
    `https://huggingface.co/datasets/Fhrozen/FSD50k/resolve/main/clips/${clip}.wav`,
    ...['-ac', '1', '-ar', '48000', '-map_metadata', '-1', '-fflags', '+bitexact', `${name}.wav`],
  );
const room = [
  'color=0x8a8f7a:s=1280x720',
  'drawbox=0:560:1280:160:0x5a4636:fill',
  'drawbox=80:90:260:300:0xb9d3e6:fill',
  'drawbox=900:200:260:360:0x3c4a5a:fill',
  'drawbox=930:240:200:60:0xa8553a:fill',
  'drawbox=930:340:200:60:0x3f7f5f:fill',
].join(',');
ff('-f', 'lavfi', '-i', room, '-frames:v', '1', 'room.png');
// 0-2.5 s empty, then 5.5 s of walking right across the frame and back out.
const x = "'if(lt(t,2.5),-2000,-700+2000*(t-2.5)/5.5)'";
ff(
  '-loop',
  '1',
  '-r',
  '30',
  '-i',
  'room.png',
  '-loop',
  '1',
  '-r',
  '30',
  '-i',
  'cutout.png',
  '-filter_complex',
  `[1]scale=-1:680[p];[0][p]overlay=x=${x}:y=40`,
  '-t',
  '8',
  ...mjpeg,
  'walk.mjpeg',
);
// Hand shown for 3 s, hidden for 2 s, so the hold and the release are both exercised.
ff(
  '-loop',
  '1',
  '-r',
  '30',
  '-i',
  'room.png',
  '-loop',
  '1',
  '-r',
  '30',
  '-i',
  'victory.jpg',
  '-filter_complex',
  "[1]scale=-1:600[p];[0][p]overlay=x='if(lt(t,2),-2000,340)':y=60",
  '-t',
  '5',
  ...mjpeg,
  'victory.mjpeg',
);

// The same hand, cut off its wall and above the wrist, waved quickly with real motion blur.
const wave = "'if(lt(t,2.5),-2000,(W-w)/2+300*sin(2*PI*(t-2.5)/1.5))'";
ff(
  ...['-loop', '1', '-r', '240', '-i', 'room.png', '-loop', '1', '-r', '240', '-i', 'victory.jpg'],
  '-filter_complex',
  "[1]crop=170:275:80:25,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':" +
    "a='if(gt(r(X,Y)-b(X,Y),38),255,0)',scale=-1:420[p];" +
    `[0][p]overlay=x=${wave}:y='150+50*sin(2*PI*t/1.1)':eval=frame,tmix=frames=5,fps=30,noise=alls=4:allf=t`,
  ...['-t', '8.5', ...mjpeg, 'waving.mjpeg'],
);

// The hard case: 2.5 s empty, then darting side to side with real motion blur (8 sub-frames averaged),
// lurching towards the camera, sensor noise, and a webcam-like brightness drift of about 15%.
const gone = 'lt(t,2.5)';
const dart = `'if(${gone},-3000,(W-w)/2+520*sin(2*PI*(t-2.5)/1.6))'`;
const zoom = "'680*(1+0.45*(1-cos(2*PI*(t-2.5)/2.75)))'";
ff(
  '-loop',
  '1',
  '-r',
  '240',
  '-i',
  'room.png',
  '-loop',
  '1',
  '-r',
  '240',
  '-i',
  'cutout.png',
  '-filter_complex',
  `[1]scale=w=-2:h=${zoom}:eval=frame[p];[0][p]overlay=x=${dart}:y=40:eval=frame,tmix=frames=5,fps=30,` +
    `eq=brightness='if(${gone},0,-0.05+0.05*cos(2*PI*(t-2.5)/2.75))':eval=frame,noise=alls=6:allf=t`,
  '-t',
  '8',
  ...mjpeg,
  'motion.mjpeg',
);

// The usual call: someone seated in the middle who never leaves, swaying a little. After an empty start
// (for tests that need the room photo) they stay for the rest of the clip.
const still = (name, seconds, from, filter) =>
  ff(
    ...['-loop', '1', '-r', '30', '-i', 'room.png', '-loop', '1', '-r', '30', '-i', 'cutout.png'],
    '-filter_complex',
    `[1]scale=-1:600[p];[0][p]overlay=x='if(lt(t,${from}),-2000,(W-w)/2+40*sin(2*PI*t/4))':y=120,noise=alls=4:allf=t${filter}`,
    ...['-t', `${seconds}`, ...mjpeg, name],
  );
still('seated.mjpeg', 12, 2.5, '');
// Never an empty frame, so nothing but learning can reveal the room.
still('present.mjpeg', 8, 0, '');
// Someone bumps the laptop at 10 s: the view jumps by 60 px and stays there.
still(
  'bump.mjpeg',
  20,
  2.5,
  ",split[a][b];[b]crop=1220:686:60:34,scale=1280:720[c];[a][c]overlay=enable='gte(t,10)'",
);
// The screen is tilted at 10 s: a true shift of the view, by 70 px sideways and 44 px up or down, and a
// little rotation. The room is drawn larger than the picture, so that new parts come into view.
const wide = room
  .replace('1280x720', '1440x840')
  .replace(/drawbox=(\d+):(\d+)/g, (_, x, y) => `drawbox=${+x + 80}:${+y + 60}`)
  .replace('80:620:1280:160', '0:620:1440:220');
const tilted = 'rotate=0.006:c=0x8a8f7a,crop=1280:720:150:104';
ff('-f', 'lavfi', '-i', wide, '-vf', tilted, '-frames:v', '1', 'tilt.png');
ff('-f', 'lavfi', '-i', wide, '-frames:v', '1', 'wide.png');
ff(
  ...['-loop', '1', '-r', '30', '-i', 'wide.png', '-loop', '1', '-r', '30', '-i', 'cutout.png'],
  '-filter_complex',
  "[1]scale=-1:600[p];[0][p]overlay=x='if(lt(t,2.5),-2000,(W-w)/2+40*sin(2*PI*t/4))':y=180,split[a][b];" +
    `[a]crop=1280:720:80:60[c];[b]${tilted}[d];[c][d]overlay=enable='gte(t,10)',noise=alls=4:allf=t`,
  ...['-t', '20', ...mjpeg, 'tilt.mjpeg'],
);
// The laptop is turned by 2 degrees and pushed 3 % closer at 10 s, which no plain shift can follow.
const turned = 'rotate=0.035:c=0x8a8f7a,scale=1484:866,crop=1280:720:122:83';
ff('-i', 'wide.png', '-vf', turned, '-frames:v', '1', 'turn.png');
ff(
  ...['-loop', '1', '-r', '30', '-i', 'wide.png', '-loop', '1', '-r', '30', '-i', 'cutout.png'],
  '-filter_complex',
  "[1]scale=-1:600[p];[0][p]overlay=x='if(lt(t,2.5),-2000,(W-w)/2+40*sin(2*PI*t/4))':y=180,split[a][b];" +
    `[a]crop=1280:720:80:60[c];[b]${turned}[d];[c][d]overlay=enable='gte(t,10)',noise=alls=4:allf=t`,
  ...['-t', '20', ...mjpeg, 'turn.mjpeg'],
);
// The light is dimmed at 10 s.
still(
  'lights.mjpeg',
  20,
  2.5,
  ",eq=brightness='if(lt(t,10),0,-0.14)':contrast='if(lt(t,10),1,0.8)':eval=frame",
);
// A cloth, folds and all, is raised in front of the person at 5 s and lowered at 11 s: a green one, and, 4 s longer,
// an off-white towel with grey-blue stripes.
for (const [name, until, colour, stripes] of [
  ['cloth', 11, '0x1f9d4d', ''],
  ['towel', 15, '0xdcd6cc', 'drawbox=0:60:520:40:0x7f93a8:fill,drawbox=0:300:520:60:0x7f93a8:fill,'],
])
  ff(
    ...['-loop', '1', '-r', '30', '-i', 'room.png', '-loop', '1', '-r', '30', '-i', 'cutout.png'],
    ...[
      '-f',
      'lavfi',
      '-i',
      `color=${colour}:s=520x420:r=30,${stripes}geq=lum='lum(X,Y)+18*sin(X/23+Y/90)':cb='cb(X,Y)':cr='cr(X,Y)'`,
    ],
    '-filter_complex',
    "[1]scale=-1:600[p];[0][p]overlay=x='if(lt(t,2.5),-2000,(W-w)/2)':y=120[q];" +
      `[q][2]overlay=x=380:y='if(between(t,5,${until}),280,800)',noise=alls=4:allf=t`,
    ...['-t', `${until + 1}`, ...mjpeg, `${name}.mjpeg`],
  );
