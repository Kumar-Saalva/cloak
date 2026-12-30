/**
 * Bodies of `vec3 paint(vec2 p, float t)` for places to be in. `p` runs from the middle of the picture, in
 * picture heights, with y downwards; `uv` from the top left. People sit in the middle, so what matters is
 * at the sides and the top.
 */

export const SYNTHWAVE = `
vec3 paint(vec2 p, float t) {
  const float HORIZON = 0.12;
  vec3 pink = vec3(1.0, 0.25, 0.65);
  if (p.y < HORIZON) {
    float up = (HORIZON - p.y) / 0.62;
    vec3 c = mix(mix(vec3(0.95, 0.35, 0.45), vec3(0.40, 0.08, 0.45), smoothstep(0.0, 0.45, up)), vec3(0.05, 0.02, 0.16), smoothstep(0.35, 1.0, up));
    vec2 cell = floor(p * 90.0);
    c += step(0.992, hash(cell)) * smoothstep(0.3, 0.8, up) * (0.5 + 0.5 * sin(t * 2.0 + hash(cell + 3.0) * 6.3));
    // The sun, cut into stripes that get wider towards the horizon.
    vec2 s = p - vec2(0.0, -0.10);
    float d = length(s) - 0.34;
    float low = clamp((s.y + 0.05) / 0.3, 0.0, 1.0);
    float stripe = smoothstep(0.0, 0.08, sin((s.y * 26.0 - t * 0.6) * 2.4) + 1.0 - 1.35 * low);
    vec3 sun = mix(vec3(1.0, 0.85, 0.35), pink, smoothstep(-0.34, 0.2, s.y));
    c = mix(c, sun, smoothstep(0.004, -0.004, d) * (s.y < -0.05 ? 1.0 : stripe));
    c += pink * 0.35 * exp(-max(d, 0.0) * 7.0);
    // Mountains at both sides, with a lit edge.
    float side = smoothstep(0.18, 0.75, abs(p.x));
    float ridge = HORIZON - side * (0.10 + 0.20 * noise(vec2(p.x * 7.0, 3.0)) + 0.05 * noise(vec2(p.x * 25.0, 8.0)));
    float under = smoothstep(ridge - 0.002, ridge + 0.002, p.y);
    c = mix(c, vec3(0.09, 0.02, 0.18), under);
    return c + vec3(0.3, 0.8, 1.0) * exp(-abs(p.y - ridge) * 160.0) * side * 0.8;
  }
  // The floor: a grid that comes closer.
  float depth = 0.16 / (p.y - HORIZON + 0.012);
  vec2 g = vec2(p.x * depth * 2.2, depth * 1.6 + t * 1.1);
  vec2 wide = vec2(0.012 * depth + 0.02, 0.018 * depth + 0.02);
  vec2 near = abs(fract(g) - 0.5);
  vec2 line = smoothstep(0.5 - wide * 1.8, vec2(0.5), near);
  float far = exp(-depth * 0.16);
  vec3 c = mix(vec3(0.30, 0.05, 0.32), vec3(0.04, 0.01, 0.12), smoothstep(0.0, 0.25, p.y - HORIZON));
  return c + mix(pink, tint, 0.5) * max(line.x, line.y) * far * 1.3 + pink * 0.5 * exp(-(p.y - HORIZON) * 30.0);
}`;

export const OCEAN = `
float fish(vec2 q, float wag) {
  // A body, and a tail behind it that swings.
  float body = length(q * vec2(1.0, 2.3)) - 0.5;
  vec2 k = q + vec2(0.62, 0.12 * wag);
  float tail = max(abs(k.y) - (0.05 - k.x) * 0.9, abs(k.x) - 0.2);
  return smoothstep(0.05, -0.05, min(body, tail));
}
vec3 paint(vec2 p, float t) {
  vec3 c = mix(tint, vec3(0.0, 0.04, 0.14), smoothstep(-0.05, 1.0, uv.y));
  // Light from the surface, in slanting shafts.
  float a = (p.x + 0.25) / (p.y + 1.25);
  float rays = noise(vec2(a * 9.0 + t * 0.12, t * 0.10)) * 0.6 + noise(vec2(a * 21.0 - t * 0.16, 4.0)) * 0.4;
  c += vec3(0.35, 0.75, 0.80) * smoothstep(0.45, 0.95, rays) * smoothstep(0.95, 0.0, uv.y) * 0.75;
  vec2 q = p * vec2(5.0, 9.0) + vec2(noise(p * 4.0 + t * 0.5), noise(p * 4.0 - t * 0.4)) * 1.6;
  c += vec3(0.5, 0.9, 0.9) * pow(1.0 - abs(noise(q + t * 0.3) * 2.0 - 1.0), 7.0) * smoothstep(0.32, 0.0, uv.y) * 0.5;
  // Three schools, further away the darker.
  for (int i = 0; i < 3; i++) {
    float k = float(i), way = mod(k, 2.0) * 2.0 - 1.0;
    float big = 0.050 + 0.016 * k;
    vec2 at = vec2(p.x * way - t * (0.05 + 0.018 * k), p.y + 0.24 - 0.21 * k + 0.02 * sin(p.x * 5.0 + t * 0.7 + k));
    vec2 cell = floor(vec2(at.x / (big * 3.6), at.y / (big * 1.9)));
    if (abs(cell.y) > 1.0 || hash(cell + k * 7.0) < 0.55) continue;
    vec2 in_ = vec2(fract(at.x / (big * 3.6)) - 0.5, fract(at.y / (big * 1.9)) - 0.5) * vec2(3.6, 1.9);
    in_ -= (vec2(hash(cell + 1.0), hash(cell + 2.0)) - 0.5) * vec2(1.2, 0.5);
    float f = fish(in_ * 1.5, sin(t * 7.0 + hash(cell) * 6.0));
    c = mix(c, mix(vec3(1.0, 0.62, 0.20), vec3(0.95, 0.85, 0.45), hash(cell + 5.0)) * (0.45 + 0.2 * k), f * 0.9);
  }
  // Weed on the sea bed.
  for (int i = 0; i < 2; i++) {
    float k = float(i);
    float x = p.x + 0.05 * sin(p.y * 7.0 + t * 0.9 + k * 2.0) * (0.5 - p.y);
    float column = floor(x * (17.0 - 5.0 * k));
    float tall = 0.10 + 0.30 * hash(vec2(column, k)) * smoothstep(0.15, 0.8, abs(p.x));
    float within = abs(fract(x * (17.0 - 5.0 * k)) - 0.5) * 2.0;
    float leaf = smoothstep(0.0, 0.03, p.y - (0.5 - tall) - within * within * 0.10) * smoothstep(0.75, 0.55, within);
    c = mix(c, vec3(0.02, 0.17 + 0.09 * k, 0.17), leaf);
  }
  // Bubbles.
  for (int i = 0; i < 2; i++) {
    float k = float(i);
    vec2 b = vec2(p.x + 0.012 * sin(p.y * 18.0 + t * 2.0), p.y + t * (0.10 + 0.05 * k)) * (9.0 + 5.0 * k);
    vec2 cell = floor(b);
    if (hash(cell + k * 11.0) < 0.80) continue;
    float r = 0.08 + 0.14 * hash(cell + 2.0);
    float d = length(fract(b) - 0.5 - (vec2(hash(cell + 4.0), hash(cell + 6.0)) - 0.5) * 0.4);
    c += vec3(0.6, 0.9, 1.0) * (smoothstep(0.035, 0.0, abs(d - r)) * 0.55 + smoothstep(r, 0.0, d) * 0.12);
  }
  return c;
}`;

export const BEACH = `
float palm(vec2 q, float t) {
  // A curved trunk with seven hanging leaves; q starts at the foot, y upwards.
  float lean = 0.16 * q.y * q.y / 0.36;
  float v = smoothstep(0.004, -0.004, abs(q.x - lean) - mix(0.017, 0.009, q.y / 0.6)) * step(q.y, 0.6) * step(-0.2, q.y);
  vec2 c = q - vec2(0.16, 0.6);
  for (int i = 0; i < 7; i++) {
    float a = -0.35 + float(i) * 0.64 + 0.04 * sin(t * 1.1 + float(i));
    vec2 along = vec2(cos(a), sin(a) * 0.75 + 0.15);
    float x = dot(c, along) / dot(along, along);
    if (x < 0.0 || x > 0.30) continue;
    vec2 d = c - along * x + vec2(0.0, x * x * 2.4);
    float across = abs(dot(d, normalize(vec2(-along.y, along.x))));
    // Cut in at the edges, like a real leaf.
    float leaf = 0.030 * sin(3.1416 * x / 0.30) * (0.65 + 0.35 * abs(sin(x * 160.0)));
    v = max(v, smoothstep(0.004, -0.002, across - leaf));
  }
  return v;
}
vec3 paint(vec2 p, float t) {
  const float SEA = 0.06, SAND = 0.30;
  vec2 sun = vec2(-0.36, -0.02);
  vec3 gold = vec3(1.0, 0.80, 0.45);
  float up = clamp((SEA - p.y) / 0.56, 0.0, 1.0);
  vec3 sky = mix(mix(tint, vec3(0.88, 0.36, 0.42), smoothstep(0.0, 0.42, up)), vec3(0.22, 0.20, 0.48), smoothstep(0.25, 1.0, up));
  vec3 c = sky;
  if (p.y < SEA) {
    float cloud = fbm(vec2(p.x * 1.6 + t * 0.015, p.y * 7.0));
    c = mix(c, mix(gold, vec3(0.75, 0.35, 0.50), up), smoothstep(0.48, 0.80, cloud) * 0.6);
    float d = length(p - sun);
    c = mix(c, vec3(1.0, 0.95, 0.78), smoothstep(0.082, 0.076, d)) + gold * 0.55 * exp(-d * 5.0);
  } else {
    float down = (p.y - SEA) / (SAND - SEA);
    c = mix(vec3(0.75, 0.42, 0.42), vec3(0.08, 0.28, 0.40), smoothstep(0.0, 0.8, down));
    float ripple = noise(vec2(p.x * 14.0 / (0.25 + down), p.y * 150.0 / (0.6 + down) - t * 1.6));
    c += (ripple - 0.5) * 0.16;
    // The path of the sun on the water.
    c += gold * exp(-abs(p.x - sun.x) * (9.0 - 4.0 * down)) * smoothstep(0.45, 0.75, ripple) * 0.9;
    // The last wave runs up the sand and back.
    float edge = SAND + 0.022 * sin(t * 0.7) + 0.014 * sin(p.x * 5.0 + t * 0.5) + 0.010 * noise(vec2(p.x * 9.0, t * 0.4));
    float dry = smoothstep(edge - 0.003, edge + 0.003, p.y);
    vec3 sand = mix(vec3(0.62, 0.42, 0.33), vec3(0.90, 0.68, 0.48), smoothstep(0.0, 0.10, p.y - edge)) * (0.90 + 0.16 * noise(p * 130.0));
    c = mix(c, sand, dry);
    c = mix(c, vec3(1.0, 0.93, 0.88), smoothstep(0.018, 0.0, abs(p.y - edge + 0.008)) * (0.5 + 0.5 * noise(vec2(p.x * 40.0, t))));
  }
  float trees = max(palm(vec2(0.80 - p.x, 0.36 - p.y), t), palm(vec2(p.x + 0.86, 0.30 - p.y) * 1.15, t + 2.0));
  return mix(c, vec3(0.09, 0.05, 0.10), trees);
}`;

export const CITY = `
vec3 paint(vec2 p, float t) {
  vec3 c = mix(vec3(0.02, 0.03, 0.10), mix(vec3(0.30, 0.13, 0.32), tint, 0.35), smoothstep(0.0, 0.75, uv.y));
  c += step(0.996, hash(floor(p * 150.0))) * smoothstep(0.35, 0.0, uv.y) * 0.7;
  vec2 m = p - vec2(0.55, -0.32);
  c = mix(c, vec3(0.98, 0.95, 0.85) * (0.86 + 0.14 * noise(p * 22.0)), smoothstep(0.062, 0.058, length(m)));
  c += vec3(0.5, 0.5, 0.7) * 0.25 * exp(-length(m) * 6.0);
  // Three rows of buildings, the nearest last.
  for (int i = 0; i < 3; i++) {
    float k = float(i);
    float wide = 0.075 + 0.045 * k;
    float x = p.x + k * 3.7 + t * 0.004 * (k + 1.0);
    float n = floor(x / wide);
    float h = hash(vec2(n, k + 1.0));
    float top = -0.20 + 0.17 * k + 0.24 * (1.0 - h) + 0.05 * step(0.7, h);
    vec2 in_ = vec2(fract(x / wide), p.y - top);
    vec3 wall = mix(vec3(0.16, 0.09, 0.22), vec3(0.025, 0.025, 0.06), k / 2.0);
    float mast = step(0.72, h) * step(abs(in_.x - 0.5) * wide, 0.0016) * step(-0.07, in_.y);
    float house = step(0.0, in_.y);
    c = mix(c, wall, max(house, mast));
    // A red lamp on every mast.
    c += vec3(1.0, 0.15, 0.1) * step(0.72, h) * exp(-length(vec2((in_.x - 0.5) * wide, in_.y + 0.07)) * 260.0) * (0.5 + 0.5 * sin(t * 2.0 + n));
    vec2 w = vec2(in_.x * floor(4.0 + 3.0 * hash(vec2(n, k + 9.0))), in_.y / (0.017 + 0.005 * k));
    vec2 id = floor(w) + vec2(n * 13.0, k * 57.0);
    vec2 pane = abs(fract(w) - 0.5);
    float lit = step(0.56, hash(id)) * step(pane.x, 0.30) * step(pane.y, 0.27) * step(0.7, w.y);
    // Now and then somebody turns a light on or off.
    lit *= step(0.12, hash(id + floor(t * 0.12 + hash(id + 3.0) * 9.0)));
    vec3 lamp = mix(vec3(1.0, 0.78, 0.42), mix(vec3(0.55, 0.80, 1.0), tint, 0.4), step(0.78, hash(id + 5.0)));
    c += house * lit * lamp * (0.30 + 0.28 * k) * (0.6 + 0.4 * hash(id + 8.0));
    c = mix(c, mix(vec3(0.30, 0.16, 0.36), tint, 0.3), (1.0 - k / 2.0) * 0.22 * smoothstep(-0.2, 0.5, p.y));
  }
  return c;
}`;

export const FIREPLACE = `
vec3 paint(vec2 p, float t) {
  float flicker = 0.82 + 0.18 * noise(vec2(t * 5.0, 1.0)) + 0.08 * noise(vec2(t * 13.0, 5.0));
  // Bricks, each its own shade.
  vec2 b = vec2(p.x * 7.0, p.y * 17.0);
  b.x += 0.5 * mod(floor(b.y), 2.0);
  vec2 id = floor(b), in_ = fract(b);
  float gap = max(smoothstep(0.035, 0.0, min(in_.x, 1.0 - in_.x)), smoothstep(0.09, 0.0, min(in_.y, 1.0 - in_.y)));
  vec3 brick = mix(vec3(0.34, 0.15, 0.11), vec3(0.50, 0.25, 0.17), hash(id)) * (0.80 + 0.35 * noise(p * 55.0));
  vec3 c = mix(brick, vec3(0.17, 0.12, 0.11), gap);
  // Two hearths, because somebody sits in front of the middle.
  vec2 q = vec2(abs(p.x) - 0.60, p.y - 0.20);
  vec2 box = abs(q - vec2(0.0, 0.05)) - vec2(0.20, 0.20);
  float open = max(box.x, box.y);
  c *= 0.42 + 0.35 * smoothstep(0.7, -0.1, length(q));
  c += tint * flicker * 0.75 * exp(-max(open, 0.0) * 5.5) * (brick * 1.5 + 0.08);
  c = mix(c, vec3(0.27, 0.22, 0.20) * (0.8 + 0.3 * noise(p * 30.0)) + tint * 0.10 * flicker, smoothstep(0.030, 0.026, open));
  if (open < 0.0) {
    c = vec3(0.035, 0.018, 0.015) + tint * 0.12 * flicker * smoothstep(0.35, -0.1, length(q - vec2(0.0, 0.15)));
    // Flames: rising noise, held together at the bottom.
    float up = clamp((0.24 - q.y) / 0.34, 0.0, 1.0);
    vec2 f = vec2(q.x * 9.0 + sign(p.x) * 5.0, q.y * 6.0 + t * 1.9);
    float heat = fbm(f + 0.8 * vec2(noise(f * 1.3 - t), 0.0));
    float shape = heat + 0.62 - up * 1.15 - abs(q.x) * (1.6 + 4.0 * up);
    vec3 flame = mix(tint * vec3(0.9, 0.35, 0.2), tint * vec3(1.0, 1.0, 0.7), smoothstep(0.25, 0.55, shape));
    flame = mix(flame, vec3(1.0, 0.93, 0.65), smoothstep(0.55, 0.85, shape));
    c = mix(c, flame * (0.9 + 0.3 * flicker), smoothstep(0.12, 0.34, shape));
    // Logs, glowing underneath.
    vec2 one = q - vec2(0.02, 0.222), two = q - vec2(-0.02, 0.180);
    one.y += one.x * 0.10;
    two.y -= two.x * 0.22;
    float log = min(length(vec2(max(abs(one.x) - 0.115, 0.0), one.y)), length(vec2(max(abs(two.x) - 0.085, 0.0), two.y))) - 0.021;
    vec3 wood = mix(vec3(0.13, 0.06, 0.035), tint, smoothstep(0.62, 0.9, noise(q * vec2(45.0, 90.0) + t * 0.2)) * 0.7 * flicker);
    c = mix(c, wood, smoothstep(0.003, -0.003, log));
  }
  // Sparks.
  vec2 s = vec2(q.x * 15.0 + 0.4 * sin(q.y * 20.0 + t), q.y * 8.0 + t * 1.5);
  float spark = step(0.93, hash(floor(s))) * smoothstep(0.12, 0.0, length(fract(s) - 0.5));
  c += vec3(1.0, 0.6, 0.2) * spark * smoothstep(0.012, -0.02, box.x) * step(-0.18, q.y) * step(q.y, 0.2);
  // The mantelpiece, with a string of small lights.
  float shelf = abs(p.y + 0.09) - 0.018;
  c = mix(c, vec3(0.24, 0.13, 0.07) * (0.8 + 0.4 * noise(vec2(p.x * 5.0, p.y * 90.0))) + tint * 0.05 * flicker, smoothstep(0.002, -0.002, shelf));
  float n = floor(p.x * 9.0);
  vec2 bulb = vec2((fract(p.x * 9.0) - 0.5) / 9.0, p.y + 0.36 - 0.05 * pow(abs(fract(p.x * 1.5) - 0.5) * 2.0, 2.0) * -1.0);
  float glow = 0.6 + 0.4 * sin(t * 1.3 + n * 2.1);
  c += vec3(1.0, 0.75, 0.40) * glow * (smoothstep(0.009, 0.005, length(bulb)) + 0.30 * exp(-length(bulb) * 38.0));
  return c;
}`;
