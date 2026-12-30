// Builds realistic footage from two private screenshots of a real desk (tests/fixtures/desk, never
// committed): room.png shows the room with the person hidden, person.png shows them. Real leaves, real
// headphones and a hoodie the colour of the wall fail in ways that drawings do not.
// Usage: node scripts/make-desk.mjs [clip...]
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

const DIR = 'tests/fixtures';
const uri = async (f) => `data:image/png;base64,${(await readFile(`${DIR}/${f}`)).toString('base64')}`;
const images = await Promise.all(['desk/room.png', 'desk/person.png'].map(uri));
const hand = `data:image/jpeg;base64,${(await readFile(`${DIR}/victory.jpg`)).toString('base64')}`;
const CLIPS = { sway: 26, wave: 14, towel: 24, torch: 26 };
const wanted = process.argv.slice(2);

async function make(browser, name, seconds) {
  const page = await browser.newPage();
  await page.evaluate(
    async ([room, person, handUrl]) => {
      const load = async (u) => createImageBitmap(await (await fetch(u)).blob());
      const canvas = (w, h) => new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
      const [r, p, h] = await Promise.all([room, person, handUrl].map(load));
      // Both pictures at 1440x810, a little larger than the camera's view, so that the view can move.
      const W = 1440;
      const H = 810;
      const bg = canvas(W, H);
      bg.drawImage(r, 8, 5, 2078, 1168, 0, 0, W, H);
      const k = W / 2078;
      // What really is behind the person: more wall, and a bed below it.
      const wall = bg.createLinearGradient(600 * k, 0, 1300 * k, 0);
      const at = (x, y) =>
        `rgb(${bg
          .getImageData(x * k, y * k, 1, 1)
          .data.slice(0, 3)
          .join(',')})`;
      wall.addColorStop(0, at(740, 120));
      wall.addColorStop(1, at(1290, 420));
      bg.fillStyle = wall;
      bg.beginPath();
      [
        [690, 190],
        [1270, 190],
        [1270, 900],
        [610, 900],
        [600, 500],
      ].forEach(([x, y]) => bg.lineTo(x * k, y * k));
      bg.fill();
      bg.fillStyle = '#b9b4ae';
      bg.beginPath();
      [
        [60, 850],
        [610, 830],
        [1270, 880],
        [1480, 1010],
        [1490, 1180],
        [60, 1180],
      ].forEach(([x, y]) => bg.lineTo(x * k, y * k));
      bg.fill();
      bg.fillStyle = '#8f8a86';
      for (let i = 0; i < 14; i++) bg.fillRect((100 + i * 95) * k, 960 * k, 50 * k, 5);
      // The person, cut out by hand, headphones included.
      const me = canvas(W, H);
      me.beginPath();
      [
        [40, 1168],
        [110, 1060],
        [200, 960],
        [330, 850],
        [400, 836],
        [480, 860],
        [570, 836],
        [645, 832],
        [615, 760],
        [610, 660],
        [640, 600],
        [665, 585],
        [668, 530],
        [700, 450],
        [780, 385],
        [850, 340],
        [890, 312],
        [960, 322],
        [1040, 326],
        [1130, 365],
        [1205, 395],
        [1245, 490],
        [1262, 560],
        [1283, 640],
        [1285, 720],
        [1270, 760],
        [1273, 830],
        [1250, 880],
        [1200, 928],
        [1140, 935],
        [1105, 990],
        [1130, 1010],
        [1220, 1030],
        [1290, 1080],
        [1370, 1130],
        [1415, 1168],
      ].forEach(([x, y]) => me.lineTo((x - 3) * k, y * k));
      me.closePath();
      me.filter = 'blur(0.7px)';
      me.fill();
      me.filter = 'none';
      me.globalCompositeOperation = 'source-in';
      me.drawImage(p, 3, 0, 2078, 1165, 0, 0, W, H);
      const palm = canvas(342, 362);
      palm.drawImage(h, 0, 0);
      const d = palm.getImageData(0, 0, 342, 362);
      for (let i = 0; i < d.data.length; i += 4) if (d.data[i] - d.data[i + 2] < 34) d.data[i + 3] = 0;
      palm.putImageData(d, 0, 0);
      const cloth = canvas(560, 460);
      for (let x = 0; x < 560; x++) {
        const f = 14 * Math.sin(x / 31) + 8 * Math.sin(x / 11);
        cloth.fillStyle = `rgb(${150 + f},${172 + f},${188 + f})`;
        cloth.fillRect(x, 0, 1, 460);
      }
      cloth.fillStyle = 'rgba(90,110,140,0.8)';
      cloth.fillRect(0, 60, 560, 26);
      cloth.fillRect(0, 380, 560, 26);
      const out = canvas(1280, 720);
      const grain = Array.from({ length: 5 }, () => {
        const g = canvas(1280, 720);
        const n = g.createImageData(1280, 720);
        for (let i = 0; i < n.data.length; i += 4) {
          const v = Math.random() < 0.5 ? 0 : 255;
          n.data.set([v, v, v, Math.random() * 14], i);
        }
        g.putImageData(n, 0, 0);
        return g.canvas;
      });
      /** `empty` leaves everyone out: the truth to compare with. */
      window.draw = (clip, t, empty) => {
        // A nudge at 13 s: half a second of movement, then the new view stays.
        const nudge = clip === 'sway' ? Math.min(1, Math.max(0, (t - 13) / 0.5)) : 0;
        const [vx, vy] = [80 + 46 * nudge, 40 + 38 * nudge];
        out.filter = 'none';
        out.setTransform(1, 0, 0, 1, -vx, -vy);
        out.drawImage(bg.canvas, 0, 0);
        if (!empty) {
          const sway =
            clip === 'sway'
              ? t < 13
                ? 130 * Math.sin((2 * Math.PI * t) / 5)
                : 25 * Math.sin(t)
              : 8 * Math.sin(t);
          out.drawImage(me.canvas, sway, 0);
          if (clip === 'wave' && t > 2) {
            // Still for two seconds, then quick waving, blurred over the exposure time.
            for (let s = 0; s < 8; s++) {
              const u = t + s / 8 / 32;
              const x = u < 4.5 ? 0 : 150 * Math.sin((2 * Math.PI * (u - 4.5)) / 0.7);
              out.globalAlpha = 1 / (s + 1);
              if (s) out.globalAlpha = 1 / 8 + 0.05;
              out.drawImage(palm.canvas, 1000 + x, 230 + 20 * Math.sin(u * 5), 330, 350);
            }
            out.globalAlpha = 1;
          }
          const up = clip === 'towel' && ((t > 7 && t < 14) || (t > 18 && t < 23));
          if (up) out.drawImage(cloth.canvas, 380 + 12 * Math.sin(t * 2), 270 + 8 * Math.sin(t * 3));
        }
        out.setTransform(1, 0, 0, 1, 0, 0);
        out.drawImage(grain[Math.floor(t * 30) % 5], 0, 0);
        // A phone's flashlight from 10 s to 15 s: a bright patch on the wall, and a camera that turns itself
        // down for it, a little late each time.
        const lit = clip === 'torch' && t >= 10 && t < 15;
        const dimmed =
          clip !== 'torch' || t < 10 ? 0 : lit ? 1 - Math.exp((10 - t) / 0.4) : Math.exp((15 - t) / 0.4);
        if (lit) {
          const beam = out.createRadialGradient(820, 260, 0, 820, 260, 620);
          beam.addColorStop(0, 'rgb(130,128,120)');
          beam.addColorStop(0.35, 'rgb(75,73,68)');
          beam.addColorStop(1, 'rgb(0,0,0)');
          out.globalCompositeOperation = 'color-dodge';
          out.fillStyle = beam;
          out.fillRect(0, 0, 1280, 720);
          out.globalCompositeOperation = 'source-over';
        }
        // The webcam keeps correcting itself: brightness, and a drift from cool to warm.
        const light =
          (1 - 0.3 * dimmed) * (1 + 0.07 * Math.sin(t / 1.7)) + (nudge ? 0.08 * Math.exp(-(t - 13)) : 0);
        const warm = 6 * Math.sin(t / 3.1);
        out.globalCompositeOperation = 'multiply';
        const c = (v) => Math.round(Math.min(255, 236 * light + v));
        out.fillStyle = `rgb(${c(warm)},${c(0)},${c(-warm)})`;
        out.fillRect(0, 0, 1280, 720);
        out.globalCompositeOperation = 'source-over';
        // The clip's time in tenths of a second, as ten black or white cells along the top edge.
        for (let b = 0; b < 10; b++) {
          out.fillStyle = (Math.floor(t * 10 + 1e-6) >> b) & 1 ? '#fff' : '#000';
          out.fillRect(b * 128, 0, 128, 8);
        }
        return out.canvas;
      };
      window.jpeg = async (clip, from, n) => {
        const parts = [];
        for (let i = 0; i < n; i++)
          parts.push(
            new Uint8Array(
              await (
                await draw(clip, (from + i) / 30, false).convertToBlob({ type: 'image/jpeg', quality: 0.92 })
              ).arrayBuffer(),
            ),
          );
        const all = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
        parts.reduce((o, b) => (all.set(b, o), o + b.length), 0);
        let s = '';
        for (let i = 0; i < all.length; i += 32768) s += String.fromCharCode(...all.subarray(i, i + 32768));
        return btoa(s);
      };
      window.still = async (clip, t) => {
        const b = new Uint8Array(
          await (await draw(clip, t, true).convertToBlob({ type: 'image/png' })).arrayBuffer(),
        );
        let s = '';
        for (const v of b) s += String.fromCharCode(v);
        return btoa(s);
      };
    },
    [...images, hand],
  );
  const chunks = [];
  for (let f = 0; f < seconds * 30; f += 30)
    chunks.push(Buffer.from(await page.evaluate(([c, a]) => window.jpeg(c, a, 30), [name, f]), 'base64'));
  await writeFile(`${DIR}/desk-${name}.mjpeg`, Buffer.concat(chunks));
  const still = (t) => page.evaluate(([c, a]) => window.still(c, a), [name, t]);
  await writeFile(`${DIR}/desk-${name}.png`, Buffer.from(await still(seconds - 5), 'base64'));
  if (name === 'torch') await writeFile(`${DIR}/desk-lit.png`, Buffer.from(await still(13), 'base64'));
  if (name === 'sway') await writeFile(`${DIR}/desk-before.png`, Buffer.from(await still(5), 'base64'));
  await page.close();
}

const browser = await chromium.launch();
await Promise.all(
  Object.entries(CLIPS)
    .filter(([name]) => !wanted.length || wanted.includes(name))
    .map(([name, seconds]) => make(browser, name, seconds)),
);
await browser.close();
