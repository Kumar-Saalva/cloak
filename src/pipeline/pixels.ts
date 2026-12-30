/** Reads frames back as small RGBA images. One reader per purpose, so sizes do not thrash. */
export class PixelReader {
  private g: OffscreenCanvasRenderingContext2D | null = null;

  read(frame: VideoFrame, w: number, h: number): ImageData {
    if (!this.g || this.g.canvas.width !== w || this.g.canvas.height !== h)
      this.g = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true, alpha: false });
    if (!this.g) throw new Error('2D canvas unavailable');
    this.g.drawImage(frame, 0, 0, w, h);
    return this.g.getImageData(0, 0, w, h);
  }
}

/** A frame as cameras deliver it: brightness at full size, two colour channels at half size. */
export interface Planes {
  data: Uint8Array;
  width: number;
  height: number;
  /** Where each channel starts, the length of its rows, and the step from one value to the next. */
  y: [offset: number, stride: number];
  u: [offset: number, stride: number];
  v: [offset: number, stride: number];
  step: 1 | 2;
  /** Brightness goes from 0 to 255 rather than from 16 to 235. */
  full: boolean;
  /** The colours are mixed as in HD video. */
  hd: boolean;
}

/** Adds up the values that each of `n` new places covers, for one row. */
function gather(
  data: Uint8Array,
  start: number,
  step: number,
  edges: Uint16Array,
  n: number,
  sums: Uint32Array,
): void {
  for (let x = 0; x < n; x++) {
    let s = 0;
    const end = edges[x + 1]!;
    for (let i = edges[x]!; i < end; i++) s += data[start + i * step]!;
    sums[x] = sums[x]! + s;
  }
}

/** Every new pixel is the mean of those it covers. Exported for its test. */
export function shrink(p: Planes, w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(w * h * 4);
  const [cw, ch] = [p.width >> 1, p.height >> 1];
  const split = (size: number, n: number): Uint16Array =>
    Uint16Array.from({ length: n + 1 }, (_, i) => Math.floor((i * size) / n));
  const [xs, ys] = [split(p.width, w), split(p.height, h)];
  // Made larger than the colour channels, neighbours share a value.
  const [cx, cy] = [split(cw, Math.min(w, cw)), split(ch, Math.min(h, ch))];
  const [cn, cm] = [cx.length - 1, cy.length - 1];
  const luma = new Uint32Array(w);
  const [us, vs] = [new Uint32Array(cn), new Uint32Array(cn)];
  // Red, green and blue from brightness and colour, for both standards.
  const range = p.full ? 1 : 255 / 224;
  const [rv, gu, gv, bu] = (p.hd ? [1.5748, 0.1873, 0.4681, 1.8556] : [1.402, 0.3441, 0.7141, 1.772]).map(
    (k) => k * range,
  ) as [number, number, number, number];
  const [scale, black] = p.full ? [1, 0] : [255 / 219, 16];
  let row = -1;
  for (let y = 0, o = 0; y < h; y++) {
    luma.fill(0);
    const [y0, y1] = [ys[y]!, ys[y + 1]!];
    // Every other row is enough when many go into one.
    const skip = y1 - y0 >= 4 ? 2 : 1;
    let rows = 0;
    for (let r = y0; r < y1; r += skip, rows++) gather(p.data, p.y[0] + r * p.y[1], 1, xs, w, luma);
    const c = Math.floor((y * cm) / h);
    if (c !== row) {
      row = c;
      us.fill(0);
      vs.fill(0);
      for (let r = cy[c]!; r < cy[c + 1]!; r++) {
        gather(p.data, p.u[0] + r * p.u[1], p.step, cx, cn, us);
        gather(p.data, p.v[0] + r * p.v[1], p.step, cx, cn, vs);
      }
    }
    const crows = cy[c + 1]! - cy[c]!;
    for (let x = 0; x < w; x++, o += 4) {
      const i = cn === w ? x : Math.floor((x * cn) / w);
      const n = crows * (cx[i + 1]! - cx[i]!);
      const l = (luma[x]! / (rows * (xs[x + 1]! - xs[x]!)) - black) * scale;
      const [u, v] = [us[i]! / n - 128, vs[i]! / n - 128];
      out[o] = l + rv * v;
      out[o + 1] = l - gu * u - gv * v;
      out[o + 2] = l + bu * u;
      out[o + 3] = 255;
    }
  }
  return out;
}

/**
 * Small pictures of a camera frame for all the models. The frame is copied out once, which neither waits for
 * the graphics chip nor takes long, and made smaller here. Frames in an unusual format go through a canvas.
 */
export class FrameReader {
  private buffer = new Uint8Array();
  private frame: VideoFrame | null = null;
  private planes: Promise<Planes | null> = Promise.resolve(null);
  private readonly made = new Map<string, Uint8ClampedArray<ArrayBuffer>>();
  private readonly canvases = new Map<string, PixelReader>();

  /** Wait for it before the next frame comes, because that one is copied to the same place. */
  async read(frame: VideoFrame, w: number, h: number): Promise<ImageData> {
    if (this.frame !== frame) {
      this.frame = frame;
      this.made.clear();
      this.planes = this.copy(frame).catch(() => null);
    }
    const key = `${w}x${h}`;
    const planes = await this.planes;
    let pixels = this.made.get(key);
    if (!pixels) {
      if (planes) pixels = shrink(planes, w, h);
      else {
        let canvas = this.canvases.get(key);
        if (!canvas) this.canvases.set(key, (canvas = new PixelReader()));
        pixels = canvas.read(frame, w, h).data;
      }
      this.made.set(key, pixels);
    }
    // A copy, since pictures are handed over to the models.
    return new ImageData(pixels.slice(), w, h);
  }

  private async copy(frame: VideoFrame): Promise<Planes | null> {
    const { format, visibleRect: seen, colorSpace } = frame;
    if ((format !== 'I420' && format !== 'NV12') || !seen) return null;
    // Turned or stretched on its way to the screen.
    const { width, height } = seen;
    if (width !== frame.displayWidth || height !== frame.displayHeight || width < 32 || height < 32)
      return null;
    const size = frame.allocationSize();
    if (this.buffer.length !== size) this.buffer = new Uint8Array(size);
    const [y, u, v] = await frame.copyTo(this.buffer);
    if (!y || !u) return null;
    const two = format === 'NV12';
    if (!two && !v) return null;
    const { matrix, fullRange } = colorSpace;
    return {
      data: this.buffer,
      width: width & ~1,
      height: height & ~1,
      y: [y.offset, y.stride],
      u: [u.offset, u.stride],
      v: two ? [u.offset + 1, u.stride] : [v!.offset, v!.stride],
      step: two ? 2 : 1,
      full: fullRange === true,
      hd: matrix ? matrix === 'bt709' : height >= 720,
    };
  }
}

/** Frames whose brightness is this close to the middle one show the same thing, apart from sensor noise. */
const ALIKE = 14;

/**
 * One clean picture from several frames. For each pixel the frames vote: the one of middle brightness wins,
 * and those that agree with it are averaged, which cancels sensor noise. So somebody who is in the way in
 * fewer than half of the frames leaves no trace.
 */
export class FrameStack {
  private readonly reader = new PixelReader();
  private frames: Uint8ClampedArray[] = [];
  private size = { w: 0, h: 0 };
  private out: Uint8Array<ArrayBuffer> | null = null;
  private row = 0;

  get count(): number {
    return this.frames.length;
  }

  add(frame: VideoFrame): void {
    const w = frame.displayWidth;
    const h = frame.displayHeight;
    if (this.size.w !== w || this.size.h !== h) {
      this.reset();
      this.size = { w, h };
    }
    this.addPixels(this.reader.read(frame, w, h).data, w, h);
  }
  addPixels(data: Uint8ClampedArray, w: number, h: number): void {
    this.size = { w, h };
    this.frames.push(data);
  }

  reset(): void {
    this.frames = [];
    this.out = null;
    this.row = 0;
  }

  /** Works for about this long, since the video waits. Returns null until the picture is done. */
  work(ms: number): { width: number; height: number; rgba: Uint8Array<ArrayBuffer> } | null {
    const { frames, size } = this;
    const n = frames.length;
    if (!n) throw new Error('no frames captured');
    const out = (this.out ??= new Uint8Array(size.w * size.h * 4));
    const light = new Int32Array(n);
    const sorted = new Int32Array(n);
    const end = performance.now() + ms;
    while (this.row < size.h) {
      for (let x = 0, o = this.row * size.w * 4; x < size.w; x++, o += 4) {
        for (let f = 0; f < n; f++) {
          const d = frames[f]!;
          const l = (d[o]! * 77 + d[o + 1]! * 150 + d[o + 2]! * 29) >> 8;
          light[f] = l;
          let k = f;
          for (; k > 0 && sorted[k - 1]! > l; k--) sorted[k] = sorted[k - 1]!;
          sorted[k] = l;
        }
        const middle = sorted[n >> 1]!;
        let [r, g, b, m] = [0, 0, 0, 0];
        for (let f = 0; f < n; f++) {
          if (Math.abs(light[f]! - middle) > ALIKE) continue;
          const d = frames[f]!;
          r += d[o]!;
          g += d[o + 1]!;
          b += d[o + 2]!;
          m++;
        }
        out[o] = r / m + 0.5;
        out[o + 1] = g / m + 0.5;
        out[o + 2] = b / m + 0.5;
        out[o + 3] = 255;
      }
      this.row++;
      if (performance.now() > end) break;
    }
    return this.row < size.h ? null : { width: size.w, height: size.h, rgba: out };
  }
}
