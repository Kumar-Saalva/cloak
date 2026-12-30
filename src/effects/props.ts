import type { Vec3 } from './face-pose';

/**
 * Low-poly things to wear, all made here from formulas. They are given in centimetres on the head of
 * CANONICAL: eyes at y 2.6, the tip of the nose at z 7.6, the top of the skull near y 12.
 *
 * Per corner: place (3), normal (3), colour (3), gloss (1). A negative colour is a share of the colour that
 * the user picked.
 */
export const PROP_SIZES = [3, 3, 3, 1];
export interface Prop {
  solid: Float32Array;
  glass?: Float32Array;
}
type Colour = Vec3;
/** The user's colour, made darker or lighter. */
const dye = (k = 1): Colour => [-k, -k, -k];
const hex = (n: number): Colour => [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const times = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => times(a, 1 / (Math.hypot(...a) || 1));

class Builder {
  readonly data: number[] = [];

  /** A smooth surface: `at` maps two numbers from 0 to 1 to a point. */
  surface(
    [nu, nv]: [number, number],
    at: (u: number, v: number) => Vec3,
    colour: Colour | ((u: number, v: number) => Colour),
    gloss = 0.2,
  ): this {
    const E = 1e-3;
    const corner = (u: number, v: number, c: Colour): number[] => {
      // Slightly inside, so that a tip where all corners meet still has a normal.
      const [a, b] = [Math.min(1 - E, Math.max(E, u)), Math.min(1 - E, Math.max(E, v))];
      const n = cross(sub(at(a + E, b), at(a - E, b)), sub(at(a, b + E), at(a, b - E)));
      return [...at(u, v), ...unit(n), ...c, gloss];
    };
    for (let i = 0; i < nu; i++)
      for (let j = 0; j < nv; j++) {
        const [u0, u1, v0, v1] = [i / nu, (i + 1) / nu, j / nv, (j + 1) / nv];
        const c = typeof colour === 'function' ? colour((u0 + u1) / 2, (v0 + v1) / 2) : colour;
        const [a, b, d, e] = [corner(u0, v0, c), corner(u1, v0, c), corner(u1, v1, c), corner(u0, v1, c)];
        this.data.push(...a, ...b, ...d, ...a, ...d, ...e);
      }
    return this;
  }

  /** Turns an outline of [radius, height] around the y axis; `place` puts it on the head. */
  lathe(
    outline: [number, number][],
    sides: number,
    place: (p: Vec3) => Vec3,
    colour: Colour | ((u: number, v: number) => Colour),
    gloss?: number,
  ): this {
    const n = outline.length - 1;
    // Each stretch is a surface of its own, which keeps the edges between them sharp.
    for (let k = 0; k < n; k++) {
      const [[r0, y0], [r1, y1]] = [outline[k]!, outline[k + 1]!];
      this.surface(
        [sides, 1],
        (u, v) => {
          const r = r0 + (r1 - r0) * v;
          return place([r * Math.cos(u * 2 * Math.PI), y0 + (y1 - y0) * v, r * Math.sin(u * 2 * Math.PI)]);
        },
        typeof colour === 'function' ? (u) => colour(u, (k + 0.5) / n) : colour,
        gloss,
      );
    }
    return this;
  }

  tube(
    path: (u: number) => Vec3,
    radius: number | ((u: number) => number),
    steps: number,
    colour: Colour,
    gloss?: number,
    sides = 6,
  ): this {
    return this.surface(
      [steps, sides],
      (u, v) => {
        const along = unit(sub(path(u + 1e-3), path(u - 1e-3)));
        // Not in line with any of the tubes here.
        const side = unit(cross(along, Math.abs(along[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]));
        const up = cross(along, side);
        const r = typeof radius === 'number' ? radius : radius(u);
        const a = v * 2 * Math.PI;
        return add(path(u), add(times(side, r * Math.cos(a)), times(up, r * Math.sin(a))));
      },
      colour,
      gloss,
    );
  }

  ball(middle: Vec3, r: number, colour: Colour, gloss?: number): this {
    return this.surface(
      [10, 7],
      (u, v) => {
        const [a, b] = [u * 2 * Math.PI, (v - 0.5) * Math.PI];
        return add(middle, [r * Math.cos(a) * Math.cos(b), r * Math.sin(b), r * Math.sin(a) * Math.cos(b)]);
      },
      colour,
      gloss,
    );
  }

  done(): Float32Array {
    return Float32Array.from(this.data);
  }
}

// --- Eyewear ---------------------------------------------------------------------------------------

/** Glasses curve round the face. */
const curved = (x: number, y: number, z = 6.1): Vec3 => [x, y, z - 0.022 * x * x];
/** A rounded lens outline: `square` 2 is an ellipse, and more is boxier. */
function rim(side: number, u: number, w: number, h: number, square: number, cat = 0): [number, number] {
  const a = u * 2 * Math.PI;
  const power = (v: number): number => Math.sign(v) * Math.abs(v) ** (2 / square);
  const [x, y] = [power(Math.cos(a)) * w, power(Math.sin(a)) * h];
  return [side * (3.35 + x), 2.15 + y + cat * Math.max(0, x) * Math.max(0, y)];
}
function spectacles(w: number, h: number, square: number, thick: number, cat: number, lens: Colour): Prop {
  const frame = new Builder();
  const glass = new Builder();
  const top = 2.15 + h * 0.45;
  for (const side of [-1, 1]) {
    const at = (u: number): Vec3 => curved(...rim(side, u, w, h, square, cat));
    frame.tube(at, thick, 28, dye(), 0.8);
    glass.surface(
      [28, 1],
      (u, v) => {
        const [x, y] = rim(side, u, w * v, h * v, square, cat);
        return curved(x, y, 6.05);
      },
      lens,
      1,
    );
    const hinge = curved(side * (3.35 + w), top);
    frame.tube(
      (u) => [
        side * (Math.abs(hinge[0]) + (8.1 - Math.abs(hinge[0])) * Math.min(1, u * 1.6)),
        top - Math.max(0, u - 0.75) * 5,
        hinge[2] - u * 12,
      ],
      thick * 1.05,
      8,
      dye(0.9),
      0.7,
    );
  }
  const near = 3.35 - w * 0.93;
  frame.tube((u) => curved((u * 2 - 1) * near, 2.5 + 0.45 * Math.sin(u * Math.PI)), thick, 6, dye(), 0.8);
  return { solid: frame.done(), glass: glass.done() };
}

// --- Hats ------------------------------------------------------------------------------------------

/** Hats sit on hair, a little to the back, and heads are longer than wide. */
const worn =
  (y: number, tilt: number, long = 1.12) =>
  ([px, py, pz]: Vec3): Vec3 => {
    const z = pz * long;
    return [
      px,
      y + py * Math.cos(tilt) + z * Math.sin(tilt),
      -3.4 - py * Math.sin(tilt) + z * Math.cos(tilt),
    ];
  };
const GOLD = hex(0xf5b82e);
/** What shows under a brim, seen from below. */
const LINING = hex(0x121015);

function topHat(): Prop {
  const on = worn(7.9, 0.16);
  const curl = (r: number, y: number): [number, number] => [r, y];
  return {
    solid: new Builder()
      .lathe(
        [curl(8, 0.1), curl(11.4, 0.5), curl(12.2, 1.3), curl(12, 1.5), curl(11.2, 0.9), curl(8, 0.6)],
        28,
        on,
        dye(),
        0.45,
      )
      .lathe(
        [
          [8.15, 0.5],
          [8, 3],
        ],
        28,
        on,
        hex(0xb3202c),
        0.5,
      )
      .lathe(
        [
          [7.9, 2.9],
          [7.6, 7],
          [8.5, 12.5],
          [8.3, 12.8],
          [0, 12.9],
        ],
        28,
        on,
        dye(),
        0.45,
      )
      .lathe(
        [
          [8.1, 0.15],
          [0, 0.6],
        ],
        28,
        on,
        LINING,
        0,
      )
      .done(),
  };
}

function crown(): Prop {
  const on = worn(9.4, 0.12);
  const POINTS = 8;
  const b = new Builder();
  for (const inner of [0, 0.35])
    b.surface(
      [POINTS * 4, 1],
      (u, v) => {
        const wave = Math.abs(((u * POINTS) % 1) * 2 - 1);
        const r = 8.1 - inner + v * 1.1 * wave;
        return on([r * Math.cos(u * 2 * Math.PI), v * (2.6 + 3.4 * wave), r * Math.sin(u * 2 * Math.PI)]);
      },
      inner ? hex(0xb97f14) : GOLD,
      0.95,
    );
  b.lathe(
    [
      [8.2, -0.1],
      [8.5, 0.2],
      [8.5, 0.9],
      [8.2, 1.2],
    ],
    32,
    on,
    hex(0xffd15c),
    0.95,
  );
  for (let i = 0; i < POINTS; i++) {
    const a = (i / POINTS) * 2 * Math.PI;
    b.ball(on([9.2 * Math.cos(a), 6.2, 9.2 * Math.sin(a)]), 0.55, hex(0xfff1d6), 1);
    const g = a + Math.PI / POINTS;
    b.ball(on([8.5 * Math.cos(g), 1.7, 8.5 * Math.sin(g)]), 0.62, i % 2 ? hex(0xd61f45) : hex(0x2563eb), 1);
  }
  return { solid: b.done() };
}

function partyHat(): Prop {
  const on = worn(11.2, 0.14, 1);
  const PALETTE = [hex(0xff4fa3), hex(0xffd60a), hex(0x22d3ee), hex(0xffffff)];
  return {
    solid: new Builder()
      .surface(
        [20, 12],
        (u, v) =>
          on([4.6 * (1 - v) * Math.cos(u * 2 * Math.PI), v * 11, 4.6 * (1 - v) * Math.sin(u * 2 * Math.PI)]),
        // Stripes that wind round the cone.
        (u, v) => PALETTE[Math.floor((u * 4 + v * 6) % 4)]!,
        0.4,
      )
      .ball(on([0, 11, 0]), 1.25, hex(0xffd60a), 0.1)
      .done(),
  };
}

function wizardHat(): Prop {
  const on = worn(7.9, 0.16);
  const b = new Builder()
    .lathe(
      [
        [7.8, 0.4],
        [13.2, -0.4],
        [13.4, -0.1],
        [7.8, 1],
      ],
      28,
      on,
      dye(0.85),
      0.15,
    )
    .lathe(
      [
        [8.1, 0.7],
        [7.7, 2.3],
      ],
      28,
      on,
      GOLD,
      0.9,
    );
  b.lathe(
    [
      [7.9, 0.45],
      [0, 0.9],
    ],
    28,
    on,
    LINING,
    0,
  );
  /** The tip hangs over to one side. */
  const cone = (u: number, v: number, wider = 0): Vec3 => {
    const r = 7.8 * (1 - v) ** 0.85 + wider;
    const bend = v * v;
    return on([
      r * Math.cos(u * 2 * Math.PI) + bend * 5,
      1 + v * 19 - bend * 2.5,
      r * Math.sin(u * 2 * Math.PI) - bend * 2,
    ]);
  };
  b.surface(
    [24, 14],
    (u, v) => cone(u, v),
    (_, v) => dye(0.85 + 0.25 * v),
    0.15,
  );
  // Stars on the front. Angle 0.25 of a turn faces the camera.
  for (const [u, v, r] of [
    [0.25, 0.3, 1.25],
    [0.12, 0.2, 0.8],
    [0.38, 0.22, 0.9],
    [0.17, 0.46, 0.8],
    [0.33, 0.5, 0.65],
    [0.02, 0.36, 0.8],
    [0.48, 0.38, 0.8],
  ] as const)
    b.surface(
      [10, 1],
      (s, t) => {
        const a = s * 2 * Math.PI + Math.PI / 2;
        const long = Math.abs(((s * 5) % 1) * 2 - 1) * 0.6 + 0.4;
        const ring = 7.8 * (1 - v) ** 0.85;
        return cone(
          u + (Math.cos(a) * r * long * t) / (2 * Math.PI * Math.max(1, ring)),
          v + (Math.sin(a) * r * long * t) / 19,
          0.14,
        );
      },
      GOLD,
      0.9,
    );
  return { solid: b.done() };
}

function catEars(): Prop {
  const b = new Builder().tube(
    (u) => {
      const a = u * Math.PI;
      return [8.6 * Math.cos(a), 3 + 9.2 * Math.sin(a), -3];
    },
    0.32,
    20,
    hex(0x1c1c22),
    0.6,
  );
  for (const side of [-1, 1]) {
    /** Hollow at the front, like a leaf that is folded a little. */
    const ear = (u: number, v: number, size: number, z: number): Vec3 => {
      const x = (u * 2 - 1) * 3.1 * (1 - v ** 1.4) * size;
      return [
        side * (5 + v * 1.4) + x,
        10.4 + v * 6.2 * size + (1 - size) * 1.2 - 0.1 * x * side,
        z - 0.12 * x * x + v * 0.5,
      ];
    };
    b.surface([8, 8], (u, v) => ear(u, v, 1, -2.6), dye(0.95), 0.15);
    b.surface([8, 8], (u, v) => ear(u, v, 1, -3.4), dye(0.7), 0.15);
    b.surface([8, 8], (u, v) => ear(u, v, 0.68, -2.35), hex(0xf7a8bd), 0.1);
  }
  return { solid: b.done() };
}

// --- Moustache -------------------------------------------------------------------------------------

function moustache(): Prop {
  const b = new Builder();
  for (const side of [-1, 1]) {
    // Several strands next to each other look like hair, and one tube looks like a sausage.
    for (let k = 0; k < 5; k++) {
      const f = (k - 2) / 2;
      b.tube(
        (u) => [
          side * (0.12 + u * 5.1),
          -2.75 + f * 0.42 * (1 - u) - 1.25 * Math.sin(u * 2.4) + 2.7 * Math.max(0, u) ** 3.2,
          6.35 - 0.085 * (u * 5.1) ** 2 + 0.25 * (1 - f * f),
        ],
        (u) => 0.42 * Math.min(1, 0.55 + u * 2) * (1 - u ** 3) + 0.05,
        14,
        dye(0.8 + 0.13 * (k % 3)),
        0.35,
      );
    }
  }
  return { solid: b.done() };
}

const make: Record<string, () => Prop> = {
  glasses: () => spectacles(2.6, 2.15, 2.6, 0.24, 0.1, hex(0xdfeeff)),
  sunglasses: () => spectacles(3, 2.35, 3.4, 0.3, 0.12, hex(0x0a0b10)),
  tophat: topHat,
  crown,
  partyhat: partyHat,
  wizardhat: wizardHat,
  catears: catEars,
  moustache,
};
const made = new Map<string, Prop>();
/** Built at the first use, which takes a few milliseconds. */
export function prop(id: string): Prop {
  let found = made.get(id);
  if (!found) made.set(id, (found = make[id]!()));
  return found;
}
