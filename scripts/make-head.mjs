// Draws a person who does not exist: a shaded head from the face mesh, with eyes, brows and lips, that
// turns, nods, blinks and opens its mouth. Tests of face effects use it, so no real face is edited, and
// the exact pose of every frame is known. Output is git-ignored. Needs ffmpeg and tests/fixtures/room.png.
import { chromium } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { headAt, SECONDS } from './head-motion.mjs';

const mesh = JSON.parse(await readFile('src/pipeline/face-mesh.json', 'utf8'));
const room = (await readFile('tests/fixtures/room.png')).toString('base64');
const browser = await chromium.launch();
const page = await browser.newPage();
await page.evaluate(
  async ([{ points, triangles }, png]) => {
    const [W, H] = [1280, 720];
    const c = new OffscreenCanvas(W, H);
    const g = c.getContext('2d');
    const bytes = Uint8Array.from(atob(png), (x) => x.charCodeAt(0));
    const back = await createImageBitmap(new Blob([bytes]));
    const RIGHT = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
    const LEFT = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
    const BROWS = [
      [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
      [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
    ];
    const OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
    const INNER = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191];
    const step = (a, b, v) => {
      const k = Math.min(1, Math.max(0, (v - a) / (b - a)));
      return k * k * (3 - 2 * k);
    };
    window.draw = async (h) => {
      const face = points.slice();
      const n = face.length / 3;
      const pull = (list, k) => {
        // Upper lid: the second half of the outline goes down to the first half.
        for (let i = 9; i < 16; i++) {
          const [up, low] = [list[i] * 3 + 1, list[16 - i] * 3 + 1];
          face[up] += (points[low] - points[up]) * k * 0.95;
        }
      };
      pull(RIGHT, h.blink);
      pull(LEFT, h.blink);
      for (let i = 0; i < n; i++) {
        const [x, y] = [points[i * 3], points[i * 3 + 1]];
        face[i * 3 + 1] -= h.jaw * 3.4 * step(-4.2, -4.6, y) * step(8, 3, Math.abs(x));
        if (y > 4 && y < 7) face[i * 3 + 1] += h.brow * 1.1 * step(4, 4.6, y) * step(7, 6, y);
      }
      const [cy, sy, cp, sp, cr, sr] = [h.yaw, h.pitch, h.roll].flatMap((a) => [Math.cos(a), Math.sin(a)]);
      /** Centimetres on the head to pixels; turned about a point between the ears. */
      const at = ([x, y, z]) => {
        z += 4;
        let [a, b, d] = [x * cy + z * sy, y, z * cy - x * sy];
        [b, d] = [b * cp + d * sp, d * cp - b * sp];
        [a, b] = [a * cr - b * sr, a * sr + b * cr];
        const near = 62 / (62 - d);
        return [h.x * H + a * h.scale * H * near, h.y * H - b * h.scale * H * near, d];
      };
      const p = (i) => at(face.slice(i * 3, i * 3 + 3));
      const path = (list) => {
        g.beginPath();
        list.forEach((i, k) => (k ? g.lineTo(...p(i).slice(0, 2)) : g.moveTo(...p(i).slice(0, 2))));
        g.closePath();
      };
      const blob = (middle, rx, ry, colour) => {
        const [x, y] = at(middle);
        g.fillStyle = colour;
        g.beginPath();
        g.ellipse(x, y, rx * h.scale * H, ry * h.scale * H, -h.roll, 0, 7);
        g.fill();
      };
      g.drawImage(back, 0, 0, W, H);
      const s = h.scale * H;
      // Shoulders and neck stay put while the head turns.
      const [bx, by] = [h.x * H, h.y * H];
      g.fillStyle = '#35507a';
      g.beginPath();
      g.moveTo(bx - 25 * s, H + 9);
      g.bezierCurveTo(bx - 24 * s, by + 15 * s, bx - 10 * s, by + 15 * s, bx, by + 14 * s);
      g.bezierCurveTo(bx + 10 * s, by + 15 * s, bx + 24 * s, by + 15 * s, bx + 25 * s, H + 9);
      g.fill();
      g.fillStyle = '#b98564';
      g.fillRect(bx - 5.2 * s, by + 4 * s, 10.4 * s, 13 * s);
      // Hair behind, ears, then the face.
      blob([0, 3.6, -5], 9.2, 10.4, '#2c211c');
      for (const side of [-1, 1]) blob([side * 7.9, 1.2, -3.4], 1.3, 2.7, '#c08a68');
      blob([0, 1.5, -2], 7.3, 9, '#c99473');
      const order = [];
      for (let t = 0; t < triangles.length; t += 3) {
        const q = [p(triangles[t]), p(triangles[t + 1]), p(triangles[t + 2])];
        const [u, v] = [q[1].map((a, k) => a - q[0][k]), q[2].map((a, k) => a - q[0][k])];
        const m = [
          (-u[1] / s) * v[2] + (u[2] * v[1]) / s,
          (u[2] * v[0]) / s - (u[0] / s) * v[2],
          ((u[0] / s) * -v[1]) / s + ((u[1] / s) * v[0]) / s,
        ];
        const length = Math.hypot(...m) || 1;
        order.push({ q, z: q[0][2] + q[1][2] + q[2][2], m: m.map((a) => a / length) });
      }
      order.sort((a, b) => a.z - b.z);
      for (const { q, m } of order) {
        if (m[2] <= 0) continue;
        const light = 0.62 + 0.42 * Math.max(0, -0.35 * m[0] + 0.45 * m[1] + 0.82 * m[2]);
        const rgb = [214, 160, 128].map((k) => Math.min(255, Math.round(k * light)));
        g.fillStyle = g.strokeStyle = `rgb(${rgb})`;
        g.beginPath();
        q.forEach(([x, y], k) => (k ? g.lineTo(x, y) : g.moveTo(x, y)));
        g.closePath();
        g.fill();
        g.stroke();
      }
      g.filter = `blur(${s * 0.12}px)`;
      g.drawImage(c, 0, 0);
      g.filter = 'none';
      for (const [list, x] of [
        [RIGHT, -3.15],
        [LEFT, 3.15],
      ]) {
        g.save();
        path(list);
        g.fillStyle = '#f3efec';
        g.fill();
        g.strokeStyle = '#4a3026';
        g.lineWidth = s * 0.28;
        g.stroke();
        g.clip();
        blob([x, 2.62, 3.6], 0.72, 0.72, '#5a3a22');
        blob([x, 2.62, 3.6], 0.34, 0.34, '#0d0a09');
        blob([x - 0.22, 2.85, 3.6], 0.13, 0.13, '#ffffff');
        g.restore();
      }
      g.fillStyle = '#2c211c';
      for (const brow of BROWS) {
        path(brow);
        g.fill();
      }
      for (const side of [-1, 1]) blob([side * 0.85, -1.75, 5.6], 0.42, 0.24, '#7a4a38');
      path(OUTER);
      g.fillStyle = '#b5605a';
      g.fill();
      path(INNER);
      g.fillStyle = '#3a1414';
      g.fill();
      g.strokeStyle = '#7d3a38';
      g.lineWidth = s * 0.12;
      g.stroke();
      const out = new Uint8Array(
        await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.93 })).arrayBuffer(),
      );
      let text = '';
      for (let i = 0; i < out.length; i += 8192) text += String.fromCharCode(...out.subarray(i, i + 8192));
      return btoa(text);
    };
  },
  [mesh, room],
);
/** `at` gives the head for every moment of a clip. */
async function film(name, seconds, at) {
  const ffmpeg = spawn(
    'ffmpeg',
    [
      ...'-y -v error -f image2pipe -framerate 30 -i - -pix_fmt yuvj420p -c:v mjpeg -q:v 3'.split(' '),
      `tests/fixtures/${name}`,
    ],
    { stdio: ['pipe', 'inherit', 'inherit'] },
  );
  for (let i = 0; i < seconds * 30; i++)
    ffmpeg.stdin.write(Buffer.from(await page.evaluate((h) => window.draw(h), at(i / 30)), 'base64'));
  ffmpeg.stdin.end();
  await new Promise((r) => ffmpeg.on('close', r));
}
await film('head.mjpeg', SECONDS, headAt);
// Not moving at all, so that whatever changes in the picture was made by Cloak.
await film('head-still.mjpeg', 1, () => ({ ...headAt(0.5), blink: 0, jaw: 0, brow: 0 }));
await browser.close();

// The head with its left hand waving beside it, and once more after 2.5 s of the empty room.
const ff = (...args) => execFileSync('ffmpeg', ['-y', '-v', 'error', ...args], { cwd: 'tests/fixtures' });
const mjpeg = ['-pix_fmt', 'yuvj420p', '-c:v', 'mjpeg', '-q:v', '3'];
ff(
  ...['-i', 'head.mjpeg', '-loop', '1', '-r', '30', '-i', 'victory.jpg', '-filter_complex'],
  "[1]crop=170:275:80:25,hflip,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':" +
    "a='if(gt(r(X,Y)-b(X,Y),38),255,0)',scale=-1:300[p];" +
    `[0][p]overlay=x='(W-w)*0.86+90*sin(2*PI*t)':y='220+30*sin(PI*t)':eval=frame,noise=alls=4:allf=t`,
  ...['-t', String(SECONDS), ...mjpeg, 'arms.mjpeg'],
);
// Two hands waving, for playing the strings in the air: one hand beside its mirror image.
ff(
  ...['-i', 'arms.mjpeg', '-filter_complex'],
  '[0]crop=640:720:640:0,split[a][b];[b]hflip[c];[c][a]hstack',
  ...['-r', '25', ...mjpeg, 'two-hands.mjpeg'],
);
ff(
  ...['-loop', '1', '-r', '30', '-t', '2.5', '-i', 'room.png', '-i', 'arms.mjpeg', '-filter_complex'],
  '[0]format=yuvj420p,setsar=1[a];[1]setsar=1[b];[a][b]concat=n=2,fps=30',
  ...[...mjpeg, 'arms-room.mjpeg'],
);
