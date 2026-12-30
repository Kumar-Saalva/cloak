import { PRELUDE } from '../glsl';

/** Between the picture and the grid on the body. Both run from 0 to 1 from the top left. */
const BODY = `
uniform vec4 body;  // middle x and y in heights of the picture, scale, tilt
uniform vec3 grid;  // middle x and y, and side, in the measure of the body
vec2 pictureAt(vec2 cell) {
  vec2 g = (grid.xy + (cell - 0.5) * grid.z) * body.z;
  float c = cos(body.w), s = sin(body.w);
  return (vec2(g.x * c - g.y * s, g.x * s + g.y * c) + body.xy) / vec2(aspect, 1.0);
}
vec2 cellAt(vec2 at) {
  vec2 d = (at * vec2(aspect, 1.0) - body.xy) / body.z;
  float c = cos(body.w), s = sin(body.w);
  return (vec2(d.x * c + d.y * s, d.y * c - d.x * s) - grid.xy) / grid.z + 0.5;
}
bool inside(vec2 p) { return p == clamp(p, 0.0, 1.0); }
uniform sampler2D frame, mask;  // the mask: the user in red, others in green
/** The user, narrower by about a pixel of the mask, so that no colour of the wall comes along. */
float surely(vec2 at) {
  vec2 px = 6.0 / vec2(720.0 * aspect, 720.0);
  float m = texture(person, at).a, own = texture(mask, at).r;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.7854;
    vec2 p = at + vec2(cos(a), sin(a)) * px;
    m = min(m, texture(person, p).a);
    own = min(own, texture(mask, p).r);
  }
  return step(0.95, m) * step(0.75, own);
}
`;

/**
 * One cell of the grid: the average colour of the user there, and alpha 1 if the cell is part of them. What was
 * known before stays where the camera does not see.
 */
export const REMEMBER = `${PRELUDE}${BODY}
uniform sampler2D before;
uniform float cells, keep, fresh, headOnly;
const int TAPS = 5;
/** Head and neck, from the middle between the ears, in distances between these. */
bool isHead(vec2 cell) {
  vec2 p = abs(grid.xy + (cell - 0.5) * grid.z - vec2(0, -0.35));
  float down = grid.y + (cell.y - 0.5) * grid.z;
  return down < 0.8 ? length(p / vec2(1.05, 1.35)) < 1.0 : p.x < 0.48 && down < 1.2;
}
void main() {
  vec4 old = texelFetch(before, ivec2(gl_FragCoord.xy), 0);
  vec2 cell = floor(uv * cells);
  vec3 sum = vec3(0);
  float sure = 0.0, cover = 0.0, seen = 0.0;
  for (int y = 0; y < TAPS; y++) for (int x = 0; x < TAPS; x++) {
    vec2 at = pictureAt((cell + (vec2(x, y) + 0.5) / float(TAPS)) / cells);
    if (!inside(at)) continue;
    seen++;
    cover += min(texture(person, at).a, smoothstep(0.2, 0.5, texture(mask, at).r));
    float w = surely(at);
    sum += texture(frame, at).rgb * w;
    sure += w;
  }
  if (fresh > 0.5) old = vec4(0);
  o = old;
  float all = float(TAPS * TAPS);
  // Not in view: as it was.
  if (seen < all * 0.5) return;
  cover /= seen;
  if (headOnly > 0.5 && !isHead((cell + 0.5) / cells)) cover = 0.0;
  bool was = old.a > 0.5;
  bool now = was ? cover > 0.4 : cover > 0.6 && sure > 1.5;
  if (now && sure > 1.5) o.rgb = was ? mix(sum / sure, old.rgb, keep) : sum / sure;
  o.a = now ? 1.0 : 0.0;
}`;

/** Reads which cell of the user a cell of the portrait shows, and its colour. */
const CELL = `
uniform sampler2D links, memory;
uniform float cells;
int numberOf(vec2 packed) { return int(packed.x * 255.0 + 0.5) + int(packed.y * 255.0 + 0.5) * 256; }
ivec2 cellOf(int i) { return ivec2(i % int(cells), i / int(cells)); }
bool used(vec2 packed) { return packed.x + packed.y < 1.99; }
`;
/** How a cell looks: the user's own colour, or picture, and what the user chose to do with it. */
const LOOK = `
uniform sampler2D levels, picture;
uniform float look, levelled, tint;
const float DOTS = 1.0, RAW = 2.0;
vec3 linearOf(vec3 c) { return mix(pow((c + 0.055) / 1.055, vec3(2.4)), c / 12.92, step(c, vec3(0.04045))); }
vec3 srgbOf(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, step(c, vec3(0.0031308)));
}
/** Only the lightness changes, in OKLab, along one curve for all. */
vec3 levelledOf(vec3 c, float power) {
  vec3 lms = pow(mat3(0.4122214708, 0.2119034982, 0.0883024619, 0.5363325363, 0.6806995451, 0.2817188376,
    0.0514459929, 0.1073969566, 0.6299787005) * linearOf(c), vec3(1.0 / 3.0));
  float l = dot(lms, vec3(0.2104542553, 0.793617785, -0.0040720468));
  float at = clamp(l, 0.0, 1.0) * 255.0;
  int i = min(int(at), 254);
  float now = mix(texelFetch(levels, ivec2(i, 0), 0).r, texelFetch(levels, ivec2(i + 1, 0), 0).r, at - float(i));
  // All three have the lightness in them with the same weight.
  lms += (now - l) * power;
  return srgbOf(mat3(4.0767416621, -1.2684380046, -0.0041960863, -3.3077115913, 2.6097574011, -0.7034186147,
    0.2309699292, -0.3413193965, 1.7076147010) * (lms * lms * lms));
}
/** Which cell of the user, where in it, which place in the portrait it goes to, and how far it is, 0..1. */
vec3 colourOf(vec2 packed, vec2 in_, ivec2 to, float way) {
  ivec2 cell = cellOf(numberOf(packed));
  vec3 c = texelFetch(memory, cell, 0).rgb;
  if (look == RAW) {
    vec2 p = pictureAt((vec2(cell) + clamp(in_, 0.0, 1.0)) / cells);
    // From one cell to the next the place jumps, which would choose a blurred copy with some of the wall in it.
    if (inside(p)) c = mix(c, textureLod(frame, p, 0.0).rgb, surely(p));
  }
  if (levelled > 0.5) c = levelledOf(c, way);
  if (tint > 0.0) {
    vec4 other = texelFetch(picture, to, 0);
    c = mix(c, other.rgb, tint * way * other.a);
  }
  return c;
}
`;
/** Lays `cover` of the colour `c` in place of the user. Other people stay as they are. */
const REPLACE = `
uniform float headOnly;
/** Between the dots is the room, or the user in the shade when the room is not known. */
void dotted(inout vec3 c, inout float cover, float far) {
  float dot_ = smoothstep(0.52, 0.42, far);
  if (headOnly > 0.5) c *= mix(0.3, 1.0, dot_);
  else cover *= dot_;
}
vec4 replaced(vec3 c, float cover) {
  vec4 p = texture(person, uv);
  // The room behind them is not known then, so nothing can stand beside them.
  if (headOnly > 0.5) return vec4(mix(p.rgb, c, cover * step(0.01, p.a) * amount), p.a);
  float rest = p.a * smoothstep(0.2, 0.5, texture(mask, uv).g);
  vec4 now = vec4(mix(p.rgb, c, cover), max(rest, cover));
  return vec4(mix(p.rgb, now.rgb, now.a > 0.0 ? amount : 0.0), mix(p.a, now.a, amount));
}
`;

/** The portrait as it stands. */
export const SETTLED = `${PRELUDE}${BODY}${CELL}${LOOK}${REPLACE}
uniform sampler2D blend;
void main() {
  vec2 at = cellAt(uv);
  vec3 c = vec3(0);
  float cover = 0.0;
  if (inside(at)) {
    ivec2 cell = min(ivec2(at * cells), ivec2(cells) - 1);
    vec4 link = texelFetch(links, cell, 0);
    float k = texelFetch(blend, cell, 0).r;
    bool a = used(link.ba), b = used(link.rg);
    if (a || b) {
      vec2 in_ = at * cells - vec2(cell);
      vec3 to = b ? colourOf(link.rg, in_, cell, 1.0) : vec3(0);
      vec3 from = a && (k < 1.0 || !b) ? colourOf(link.ba, in_, cell, 1.0) : to;
      if (!b) to = from;
      cover = mix(a ? 1.0 : 0.0, b ? 1.0 : 0.0, k);
      c = mix(from, to, k);
      if (look == DOTS) dotted(c, cover, length(in_ - 0.5));
    }
  }
  o = replaced(c, cover);
}`;

/** How far each cell is on its way from its place on the user to that in the portrait. */
const WAY = `
uniform sampler2D starts;
uniform float flown, one, later, away;
/** Where a cell of the user leaves from: its place on them, or in the picture before this one. */
vec2 startOf(vec2 packed) {
  ivec2 cell = cellOf(numberOf(packed));
  if (away > 0.5) cell = cellOf(numberOf(texelFetch(starts, cell, 0).rg));
  return (vec2(cell) + 0.5) / cells;
}
/** The head goes first, though not in a row. */
float wayOf(vec2 from) {
  float delay = later * mix(from.y, hash(from), 0.45);
  float t = clamp((flown - delay) / one, 0.0, 1.0);
  return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
}
`;
/** A place on the grid in four bytes. */
const PACKED = `
vec4 packed(vec2 at) {
  vec2 v = floor(clamp(at, 0.0, 1.0) * 65535.0 + 0.5);
  return vec4(mod(v, 256.0), floor(v / 256.0)).xzyw / 255.0;
}
vec2 unpacked(vec4 c) { c = floor(c * 255.0 + 0.5); return (c.xz + c.yw * 256.0) / 65535.0; }
`;

/** Where each cell is now. All are at home at the start and in the portrait at the end, exactly. */
export const PLACE = `${PRELUDE}${CELL}${WAY}${PACKED}
void main() {
  ivec2 cell = ivec2(gl_FragCoord.xy);
  vec4 link = texelFetch(links, cell, 0);
  if (!used(link.rg)) { o = vec4(0); return; }
  vec2 from = startOf(link.rg), to = (vec2(cell) + 0.5) / cells;
  float way = wayOf(from);
  vec2 d = to - from;
  // A slight swirl, all in the same direction, and a little of everyone's own.
  vec2 side = vec2(-d.y, d.x) * 0.3 + (vec2(hash(from + 3.0), hash(from + 7.0)) - 0.5) * 0.08;
  o = packed(from + d * way + side * sin(way * 3.14159));
}`;

/** Every cell as one point on the fine grid. */
export const SEED_AT = `#version 300 es
precision highp float;
uniform sampler2D links, places;
uniform float cells, upright, wide;
flat out vec4 number;
${PACKED}
void main() {
  int n = int(cells);
  ivec2 cell = ivec2(gl_VertexID % n, gl_VertexID / n);
  vec4 link = texelFetch(links, cell, 0);
  vec2 at = unpacked(texelFetch(places, cell, 0)) * 2.0 - 1.0;
  number = vec4(gl_VertexID % 256, gl_VertexID / 256, 0, 255) / 255.0;
  gl_PointSize = wide;
  gl_Position = link.r + link.g < 1.99 ? vec4(at.x, -at.y * upright, 0, 1) : vec4(2, 2, 2, 1);
}`;
export const SEED = `#version 300 es
precision highp float;
flat in vec4 number;
out vec4 o;
void main() { o = number; }`;

/** The nearest of the cells that are known within one jump. */
const NEAREST = `
uniform sampler2D nearest, places;
uniform float fine;
vec4 nearestTo(vec2 at, ivec2 here, int jump) {
  vec4 best = vec4(0);
  float least = 1e9;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    ivec2 p = here + ivec2(x, y) * jump;
    if (p != clamp(p, ivec2(0), ivec2(fine) - 1)) continue;
    vec4 found = texelFetch(nearest, p, 0);
    if (found.a < 0.5) continue;
    vec2 d = unpacked(texelFetch(places, cellOf(numberOf(found.rg)), 0)) - at;
    if (dot(d, d) < least) { least = dot(d, d); best = found; }
  }
  return best;
}
`;
export const FLOOD = `${PRELUDE}${CELL}${PACKED}${NEAREST}
uniform float jump;
void main() { o = nearestTo(gl_FragCoord.xy / fine, ivec2(gl_FragCoord.xy), int(jump)); }`;

/** The cells on their way. They are square at both ends, and in between they flow into the gaps. */
export const FLYING = `${PRELUDE}${BODY}${CELL}${LOOK}${REPLACE}${WAY}${PACKED}${NEAREST}
void main() {
  vec2 at = cellAt(uv);
  vec3 c = vec3(0);
  float cover = 0.0;
  if (inside(at)) {
    vec4 found = nearestTo(at, min(ivec2(at * fine), ivec2(fine) - 1), 1);
    if (found.a > 0.5) {
      ivec2 cell = cellOf(numberOf(found.rg));
      vec4 link = texelFetch(links, cell, 0);
      vec2 off = (at - unpacked(texelFetch(places, cell, 0))) * cells, d = abs(off);
      float way = wayOf(startOf(link.rg));
      float loose = sin(3.14159 * way);
      // The corners go first, so that a lonely cell is a drop.
      float far = mix(max(d.x, d.y), length(d), smoothstep(0.0, 0.3, loose));
      cover = step(far, 0.502 + 0.95 * loose);
      c = colourOf(link.rg, off + 0.5, cell, max(way, away));
      if (look == DOTS) dotted(c, cover, length(off));
    }
  }
  o = replaced(c, cover);
}`;
