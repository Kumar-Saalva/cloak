import { cloakCamera, expect, test } from '../e2e/fixtures';

interface Page {
  __cloak: {
    cloak: {
      ml: {
        request(type: string, job: object, give: Transferable[], ms: number): Promise<{ data: Uint8Array }>;
      };
      primary: {
        real: MediaStreamTrack;
        reader: { constructor: new () => { read(f: VideoFrame, w: number, h: number): Promise<ImageData> } };
      };
    };
  };
}

test.describe('small pictures for the models', () => {
  test.use({ footage: 'motion.mjpeg' });
  for (const [width, height] of [
    [1280, 720],
    [640, 360],
  ] as const)
    test(`look like those of a canvas, from ${height} rows`, async ({ meet }) => {
      await meet.open({ video: { ...cloakCamera(), width, height } });
      await meet.loaded();
      const found = await meet.page.evaluate(async () => {
        const { ml, primary } = (window as unknown as Page).__cloak.cloak;
        const reader = new primary.reader.constructor();
        const frames = new (
          window as unknown as {
            MediaStreamTrackProcessor: new (o: object) => { readable: ReadableStream<VideoFrame> };
          }
        ).MediaStreamTrackProcessor({ track: primary.real.clone() }).readable.getReader();
        const out = { format: '', matrix: '', off: [0, 0, 0], ms: [0, 0], overlap: 1, all: 0, seen: 0 };
        // Somebody walks in and out, and an empty room says nothing about outlines.
        const N = 200;
        let n = 0;
        for (; n < N && out.seen < 15; n++) {
          const { value: frame } = await frames.read();
          if (!frame) break;
          out.format = frame.format ?? '';
          out.matrix = `${frame.colorSpace.matrix} ${frame.colorSpace.fullRange} ${frame.codedWidth}`;
          for (const [w, h] of [
            [256, 144],
            [480, 270],
          ] as const) {
            const g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
            let t = performance.now();
            g.drawImage(frame, 0, 0, w, h);
            const old = g.getImageData(0, 0, w, h);
            out.ms[0]! += performance.now() - t;
            t = performance.now();
            const now = await reader.read(frame, w, h);
            out.ms[1]! += performance.now() - t;
            for (let c = 0; c < 3; c++) {
              let sum = 0;
              for (let p = c; p < now.data.length; p += 4) sum += Math.abs(now.data[p]! - old.data[p]!);
              out.off[c]! += sum / (w * h) / 2;
            }
            if (w !== 256) continue;
            const mask = async (image: ImageData): Promise<Uint8Array> =>
              (
                await ml.request(
                  'segment',
                  { image, timestamp: performance.now() },
                  [image.data.buffer],
                  5000,
                )
              ).data;
            // Twice the same picture first, or the first of the two would be mixed with the last frame.
            await mask(new ImageData(old.data.slice(), w, h));
            const [a, b] = [await mask(old), await mask(now)];
            let [both, either] = [0, 0];
            for (let p = 0; p < a.length; p++) {
              const [x, y] = [a[p]! > 127, b[p]! > 127];
              if (x && y) both++;
              if (x || y) either++;
            }
            if (either < a.length * 0.02) continue;
            out.seen++;
            out.overlap = Math.min(out.overlap, both / either);
            out.all += both / either;
          }
          frame.close();
        }
        out.ms = out.ms.map((v) => v / n);
        out.off = out.off.map((v) => v / n);
        out.all /= out.seen;
        await frames.cancel();
        return out;
      });
      console.log(height, JSON.stringify(found));
      expect(found.seen).toBeGreaterThan(5);
      for (const off of found.off) expect(off).toBeLessThan(4);
      expect(found.all).toBeGreaterThan(0.98);
      // A sliver of a person at the edge of the picture.
      expect(found.overlap).toBeGreaterThan(0.95);
    });
});
