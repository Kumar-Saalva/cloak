/**
 * All passes draw one oversized triangle. Textures and framebuffers keep video order (row 0 = top),
 * so intermediate passes need no flip; only drawing to the canvas does (flip = 1).
 */
export const VERTEX = `#version 300 es
uniform float flip;
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = vec2(p.x, mix(p.y, 1.0 - p.y, flip));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEAD = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
`;

export const NOISE = `
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x),
             mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
`;

/**
 * The room picture. `plate` holds (colour * confidence, confidence), so every mip level averages only the
 * parts that have been seen. `fill` is a small picture of guesses for the rest, made by FILL.
 */
const ROOM = `
uniform sampler2D plate, fill, source, painted;
uniform vec3 gain, offset;
vec3 roomAt(vec2 p) {
  vec4 seen = textureLod(plate, p, 0.0);
  // Mip 4 averages 16x16 pixels, so what is known fades into what is guessed instead of ending in blocks.
  float sure = seen.a * smoothstep(0.35, 0.95, textureLod(plate, p, 4.0).a);
  vec3 c = seen.rgb / max(seen.a, 1e-3);
  if (sure < 0.99) {
    vec3 guess = texture(fill, p).rgb;
    vec4 from = texture(source, p);
    if (from.b > 0.01) {
      vec4 copy = textureLod(plate, from.rg, 0.0);
      guess = mix(guess, copy.rgb / max(copy.a, 1e-3), from.b * smoothstep(0.5, 0.9, copy.a));
    }
    vec4 art = texture(painted, p);
    guess = guess * (1.0 - art.a) + art.rgb;
    c = mix(guess, c, sure);
  }
  // Matched to the live light by exposure.ts.
  return c * gain + offset;
}
`;

/** Region numbers, shared with compositor.ts. */
export const REGION = { person: 0, exceptHead: 1, head: 2, shape: 3, clothes: 4 } as const;

/**
 * Decides what to hide, at model resolution.
 *
 * Person: the model misses blurred arms, and the sliver of a person who is only entering the frame. So
 * close to a detected person, and near the left and right edges, anything that clearly differs from the
 * room picture counts too. Elsewhere differences are left alone: a lamp switched on across the room
 * should not start flickering.
 *
 * Smoothing over time depends on motion per pixel. Where the mask is steady it changes slowly, which
 * stops edge flicker; where it jumps it follows at once. It always shrinks more slowly than it grows,
 * since covering too much only shows more room, while covering too little exposes a moving arm.
 */
export const HIDE = `${HEAD}${ROOM}
uniform sampler2D mask, classes, shape, previous, frame;
uniform int region;
uniform float hands;     // 1 = what "shape" shows belongs to the person
uniform float astray;    // 1 = the camera has just moved, so the room picture says nothing
uniform vec2 drift;      // the body has moved this far since the classes were found
const float EDGE = 0.14; // width of the guarded side strips

float person() {
  vec4 p = textureLod(plate, uv, 2.0);
  float strange = 0.0;
  if (p.a > 0.9) {
    vec3 d = abs(textureLod(frame, uv, 2.0).rgb - p.rgb / p.a * gain - offset);
    float strip = 1.0 - smoothstep(EDGE * 0.7, EDGE, min(uv.x, 1.0 - uv.x));
    // Mip 5 averages 32x32 mask texels, so any person within ~1/8 of the frame width registers.
    float near = smoothstep(0.02, 0.08, textureLod(mask, uv, 5.0).r);
    strange = max(strip, near) * smoothstep(0.08, 0.16, max(d.r, max(d.g, d.b))) * (1.0 - astray);
  } else {
    // Never seen without the person: more likely their headphones than the room.
    strange = smoothstep(0.08, 0.2, textureLod(mask, uv, 4.0).r);
  }
  return max(max(texture(mask, uv).r, strange), texture(shape, uv).r * hands);
}
void main() {
  vec2 body = uv - drift;
  vec2 c = texture(classes, body).rg;  // r = face and hair, g = clothes
  float now;
  if (region == ${REGION.person}) now = person();
  // The head is kept a little generously, or its outline would be eaten by the growing step.
  else if (region == ${REGION.exceptHead}) now = person() * (1.0 - smoothstep(0.2, 0.5, max(c.r, textureLod(classes, body, 2.0).r)));
  else if (region == ${REGION.head}) now = c.r;
  else if (region == ${REGION.shape}) now = texture(shape, uv).r;
  else now = c.g;
  float before = texture(previous, uv).r;
  float motion = smoothstep(0.1, 0.35, abs(now - before));
  o = vec4(now > before ? mix(before, now, mix(0.5, 1.0, motion)) : mix(before, now, mix(0.12, 0.4, motion)));
}`;

/**
 * Joint bilateral upsampling: each pixel averages the 5x5 nearest mask texels, favouring those whose
 * camera colour resembles its own, so the edge follows hair and shoulders instead of mask blocks.
 */
export const BILATERAL = `${HEAD}
uniform sampler2D mask, frame;
uniform vec2 maskSize;
uniform int reach;  // 2 normally, 1 at reduced quality
// Larger = colour matters more. 40 separates skin from a wall without splitting patterned shirts.
const float COLOUR = 40.0;
const float SPACE = 0.35;
void main() {
  vec3 here = texture(frame, uv).rgb;
  vec2 cell = floor(uv * maskSize) + 0.5;
  float sum = 0.0, total = 0.0;
  for (int y = -reach; y <= reach; y++) for (int x = -reach; x <= reach; x++) {
    vec2 q = (cell + vec2(x, y)) / maskSize;
    vec2 d = q * maskSize - uv * maskSize;
    vec3 c = texture(frame, q).rgb - here;
    float w = exp(-SPACE * dot(d, d) - COLOUR * dot(c, c)) + 1e-5;
    sum += w * texture(mask, q).r;
    total += w;
  }
  // The person counts from 15% confidence: hiding needs recall more than precision.
  o = vec4(smoothstep(0.15, 0.55, sum / total));
}`;

/** One axis of a max filter: grows the mask to cover halos and motion blur. */
export const DILATE = `${HEAD}
uniform sampler2D mask;
uniform vec2 stride;
uniform int radius;
void main() {
  float m = 0.0;
  for (int i = -radius; i <= radius; i++) m = max(m, texture(mask, uv + stride * float(i)).r);
  o = vec4(m);
}`;

/** One axis of a Gaussian blur: softens the grown edge. */
export const FEATHER = `${HEAD}
uniform sampler2D mask;
uniform vec2 stride;
uniform int radius;
void main() {
  float sigma = max(float(radius) * 0.5, 0.5), sum = 0.0, total = 0.0;
  for (int i = -radius; i <= radius; i++) {
    float w = exp(-0.5 * float(i * i) / (sigma * sigma));
    sum += w * texture(mask, uv + stride * float(i)).r;
    total += w;
  }
  o = vec4(sum / total);
}`;

// --- Room memory --------------------------------------------------------------------------------

/** Loads a stored picture, turning it into the (colour * confidence, confidence) form. */
export const LOAD_ROOM = `${HEAD}
uniform sampler2D picture;
void main() { vec4 c = texture(picture, uv); o = vec4(c.rgb * c.a, c.a); }`;

/**
 * Counts how long each spot has been clearly background: 1/30 per step, back to zero as soon as a
 * person or a hidden thing comes close (mip 4 looks about 16 mask texels around, wide enough for the
 * soft outline that the mask leaves out).
 *
 * red = that count. green = how long the spot has not changed at all, blue = its brightness since then.
 * Something that differs from the room picture but stays perfectly still for 4 s is not a person: it is
 * the room now, and the picture is wrong. Without this, one wrong patch would hide its own correction.
 * Close to a person it may be something they hold, so there it takes twice as long, and a photo of the
 * room is never overruled.
 */
export const STREAK = `${HEAD}
uniform sampler2D mask, region, previous, frame, shape;
uniform vec3 gain, offset;
uniform float rush, trusted;
uniform float margin;  // mip level: how far from the shape to stay
uniform float frames;  // camera frames since the last look
void main() {
  vec4 before = texture(previous, uv);
  // A margin, or the blurred outline of a hand would slip in, or the hair showing above a towel.
  float person = max(textureLod(mask, uv, 4.0).r, textureLod(shape, uv, margin).r) * 2.0;
  // Below a person is more person, even where the model overlooks a shirt that matches the wall.
  for (float i = 1.0; i <= 12.0; i++)
    person = max(person, step(0.6, textureLod(mask, vec2(uv.x, uv.y * (1.0 - i / 12.0)), 3.0).r));
  float light = dot((textureLod(frame, uv, 2.0).rgb - offset) / gain, vec3(0.3, 0.59, 0.11));
  float same = abs(light - before.b) < 0.03 && person < 0.04 ? 1.0 : 0.0;
  bool near = textureLod(mask, uv, 5.0).r > 0.02;
  float still = same * min(1.0, before.g + (near ? 1.0 - trusted : 2.0) * frames / 255.0);
  if (near && trusted > 0.5) still = 0.0;
  // Right after a bump everything differs a little, so differences say nothing about people.
  float busy = still > 0.99 || rush > 0.5 ? person : max(person, texture(region, uv).r);
  o = vec4(busy < 0.04 ? min(1.0, before.r + 1.0 / 30.0) : 0.0, still, same > 0.5 ? before.b : light, 1.0);
}`;

/** Confirmed background needs this streak: 8 steps. */
const CONFIRMED = '0.25';
/** One frame could be a slip of the model, so even a first look needs 3 steps. */
const GLIMPSED = '0.09';

/**
 * Learns the room. Without a captured photo, a spot never seen before is taken quickly and then
 * averaged as it stays clear. With a photo (trusted = 1) learning only follows slow local changes such
 * as moving sunlight: a large difference is more likely a person the model missed than a new room.
 * Colours are stored as they would look in the photo's light, hence the inverse of gain and offset.
 */
export const LEARN = `${HEAD}
uniform sampler2D room, frame, streak;
uniform vec3 gain, offset;
uniform float trusted;
uniform float rush;  // 1 = the picture was just moved to a new view and needs touching up
void main() {
  vec4 old = texture(room, uv);
  float clear = texture(streak, uv).r;
  bool settled = texture(streak, uv).g > 0.99;
  vec3 seen = clamp((texture(frame, uv).rgb - offset) / gain, 0.0, 1.0);
  vec3 known = old.rgb / max(old.a, 1e-3);
  float rate = 0.0, sure = old.a;
  if (trusted > 0.5) {
    vec3 d = abs(textureLod(room, uv, 2.0).rgb / max(textureLod(room, uv, 2.0).a, 1e-3)
      - (textureLod(frame, uv, 2.0).rgb - offset) / gain);
    if (clear >= ${CONFIRMED} && (settled || max(d.r, max(d.g, d.b)) < 0.07)) rate = 0.06;
  } else if (old.a < 0.02 && clear > ${GLIMPSED}) {
    rate = 1.0;
    sure = 0.3;
  } else if (clear >= ${CONFIRMED}) {
    // A wall that is known well does not turn into a hand or a towel, unless that stays for good.
    vec4 was = textureLod(room, uv, 2.0);
    vec3 d = abs(was.rgb / max(was.a, 1e-3) - (textureLod(frame, uv, 2.0).rgb - offset) / gain);
    bool other = old.a > 0.6 && rush < 0.5 && !settled && max(d.r, max(d.g, d.b)) > 0.08;
    if (!other) rate = rush > 0.5 || settled ? 0.4 : mix(0.4, 0.06, old.a);
    if (!other) sure = min(1.0, old.a + 0.08);
  }
  o = vec4(mix(known, seen, rate) * sure, sure);
}`;

/** Walks from a spot to the nearest known part of the room. Returns its colour, and the distance or 0. */
const NEAREST = `
vec4 known(vec2 p) {
  vec4 c = textureLod(plate, p, 4.0);
  return vec4(c.rgb / max(c.a, 1e-3), c.a);
}
vec4 nearest(vec2 way) {
  const float STEPS = 60.0;
  for (float i = 1.0; i < STEPS; i++) {
    vec2 p = uv + way * i / STEPS;
    if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) return vec4(0);
    if (known(p).a < 0.9) continue;
    // Find the border to a fraction of a step, or slanted ones turn into beads.
    float from = i - 1.0, to = i;
    for (int j = 0; j < 4; j++) {
      float mid = (from + to) / 2.0;
      if (known(uv + way * mid / STEPS).a < 0.9) from = mid; else to = mid;
    }
    p = uv + way * to / STEPS;
    // A little further on: right at the border the person's own outline may have been learned.
    vec4 c = known(clamp(p + way * 0.02, 0.0, 1.0));
    return vec4(c.a < 0.9 ? known(p).rgb : c.rgb, to / STEPS);
  }
  return vec4(0);
}
`;

/**
 * Guesses the unseen parts, in two steps. First, what kind of surface is it? Where left and right look
 * alike (a floor, a desk) it is that; otherwise whatever is above the person, usually the wall. Then the
 * known surroundings of that kind are blended from all directions, so the guess meets the wall around it
 * without a step, and a plant beside the person is not smeared across it.
 */
export const FILL = `${HEAD}
uniform sampler2D plate;
${NEAREST}
void main() {
  vec4 left = nearest(vec2(-1, 0)), right = nearest(vec2(1, 0)), above = nearest(vec2(0, -1));
  vec3 kind = above.rgb;
  // One odd thing straight above, such as hair showing over a towel, must not decide for the whole column.
  vec4 aboveLeft = nearest(vec2(-0.5, -1)), aboveRight = nearest(vec2(0.5, -1));
  if (above.a > 0.0 && aboveLeft.a > 0.0 && aboveRight.a > 0.0
      && distance(aboveLeft.rgb, aboveRight.rgb) < min(distance(kind, aboveLeft.rgb), distance(kind, aboveRight.rgb)))
    kind = (aboveLeft.rgb + aboveRight.rgb) / 2.0;
  float sides = 0.0;
  if (left.a > 0.0 && right.a > 0.0) {
    vec3 d = abs(left.rgb - right.rgb);
    sides = 1.0 - smoothstep(0.1, 0.2, max(d.r, max(d.g, d.b)));
  }
  if (above.a == 0.0) {
    kind = left.a > 0.0 && (right.a == 0.0 || left.a < right.a) ? left.rgb : right.rgb;
    sides = min(sides, 1.0);
  }
  if (sides > 0.0) kind = mix(kind, (left.rgb * right.a + right.rgb * left.a) / (left.a + right.a), sides);
  vec4 sum = vec4(kind, 1.0) * 1e-3;
  if (left.a + right.a + above.a == 0.0) sum = vec4(0);
  for (float i = 0.0; i < 16.0; i++) {
    float turn = 6.2832 * i / 16.0;
    vec4 c = nearest(vec2(cos(turn), sin(turn) * 1.6));
    if (c.a == 0.0) continue;
    vec3 d = c.rgb - kind;
    sum += vec4(c.rgb, 1.0) * exp(-dot(d, d) / 0.012) / (c.a * c.a);
  }
  if (sum.a == 0.0)
    for (int level = 4; level <= 11 && sum.a < 0.98; level++) {
      vec4 m = textureLod(plate, uv, float(level));
      float w = (1.0 - sum.a) * clamp(m.a * 2.0, 0.0, 1.0);
      sum += vec4(m.rgb / max(m.a, 1e-3), 1.0) * w;
    }
  o = vec4(sum.rgb / max(sum.a, 1e-3), 1.0);
}`;

/**
 * Below something rich in detail, such as a plant, a smooth guess looks like fog. There the part above is
 * mirrored downwards instead. red, green = where to copy from, blue = how much.
 */
export const SOURCE = `${HEAD}
uniform sampler2D plate;
${NEAREST}
void main() {
  vec4 above = nearest(vec2(0, -1));
  o = vec4(0);
  if (above.a == 0.0) return;
  float edge = uv.y - above.a - 0.02;
  // Back and forth over at most a third of the picture above the edge.
  float reach = min(edge, 0.33);
  if (reach < 0.08) return;
  float t = mod(uv.y - edge, 2.0 * reach);
  vec2 from = vec2(uv.x, edge - (t < reach ? t : 2.0 * reach - t));
  float busy = 0.0;
  for (float k = 0.0; k < 5.0; k++) for (float x = -1.0; x < 2.0; x++) {
    vec2 p = vec2(uv.x + x * 0.03, edge - reach * (k + 0.5) / 5.0);
    vec4 a = textureLod(plate, p, 2.0), b = textureLod(plate, p, 5.0);
    vec3 d = abs(a.rgb / max(a.a, 1e-3) - b.rgb / max(b.a, 1e-3));
    busy += min(a.a, b.a) * max(d.r, max(d.g, d.b)) / 15.0;
  }
  o = vec4(from, smoothstep(0.05, 0.09, busy), 1.0);
}`;

/** Softens the guesses, so their rows do not show as streaks: a haze rather than a pattern. */
export const HAZE = `${HEAD}
uniform sampler2D picture;
void main() {
  vec3 sum = vec3(0);
  float total = 0.0;
  for (int y = -4; y <= 4; y++) for (int x = -2; x <= 2; x++) {
    float w = exp(-0.15 * float(x * x + y * y));
    sum += w * texture(picture, uv + vec2(x, y) / vec2(textureSize(picture, 0))).rgb;
    total += w;
  }
  o = vec4(sum / total, 1.0);
}`;

/** The room as displayed, holes filled: for the debug preview and for saving what was learned. */
export const SHOW_ROOM = `${HEAD}${ROOM}
void main() { o = vec4(roomAt(uv), textureLod(plate, uv, 0.0).a); }`;

// --- Matching the edge ---------------------------------------------------------------------------

/**
 * How much the hidden part must be lightened or tinted to meet the live picture around it. One overall
 * light correction cannot follow a webcam everywhere, and the eye finds the slightest step along an
 * outline. So from each spot this looks outwards in all directions to where the visible room begins. Where
 * the hidden part was once seen, only the light can be off, so there the live picture is compared with the
 * room picture of the same place. A guess can be off by itself, so it is compared with what is next to it.
 */
export const SEAM = `${HEAD}${ROOM}
uniform sampler2D frame, mask;
// Larger differences are not light but something in front of the room, such as a card held in a hand.
uniform float most;
const float STEPS = 40.0;
float hidden(vec2 p) { return texture(mask, p).r; }
void main() {
  vec4 sum = vec4(0.0, 0.0, 0.0, 0.02);
  float sure = smoothstep(0.35, 0.95, textureLod(plate, uv, 4.0).a);
  for (float i = 0.0; i < 16.0; i++) {
    float turn = 6.2832 * (i + 0.5) / 16.0;
    vec2 way = vec2(cos(turn), sin(turn) * 1.6) / STEPS;
    for (float k = 0.0; k < 30.0; k++) {
      vec2 p = uv + way * k;
      if (p.x < 0.0 || p.x > 1.0 || p.y < 0.0 || p.y > 1.0) break;
      if (hidden(p) > 0.02) continue;
      // Clear of the outline by more than one averaged block.
      vec2 at = clamp(p + way, 0.0, 1.0);
      vec4 there = textureLod(plate, at, 4.0);
      vec3 live = textureLod(frame, at, 4.0).rgb;
      vec3 light = live - (there.rgb / max(there.a, 1e-3) * gain + offset);
      vec3 step1 = live - (texture(fill, k > 1.0 ? p - way : p).rgb * gain + offset);
      // A large step is a real edge, such as a table against the wall.
      float fits = 1.0 - smoothstep(0.08, 0.14, length(step1));
      vec3 d = mix(mix(light, step1, fits), light, sure);
      // Only plain surfaces that really are the room: no face, and no leaf against another leaf.
      vec3 wrong = abs(light);
      vec3 busy = abs(live - textureLod(frame, at, 2.0).rgb) + abs(live - textureLod(frame, clamp(at + way, 0.0, 1.0), 4.0).rgb);
      float w = step(0.9, there.a) * (1.0 - smoothstep(most * 0.55, most, max(wrong.r, max(wrong.g, wrong.b))))
        * (1.0 - smoothstep(0.05, 0.15, max(busy.r, max(busy.g, busy.b))));
      sum += vec4(d, 1.0) * w / ((k + 1.0) * (k + 1.0)) * 4.0;
      break;
    }
  }
  o = vec4(sum.rgb / sum.a, 1.0);
}`;

// --- Final picture ------------------------------------------------------------------------------

/** Transition numbers, shared with compositor.ts. */
export const TRANSITION = {
  fade: 0,
  shimmer: 1,
  dust: 2,
  sparkle: 3,
  glitch: 4,
  teleport: 5,
  portal: 6,
} as const;

/** When each cell of the picture turns to dust, 0..0.6: a wave from left to right, broken up by noise. */
const DUST = `
uniform vec2 span;  // left and right edge of the person
float dustTime(vec2 p) {
  float wave = clamp((p.x - span.x) / max(span.y - span.x, 0.05), 0.0, 1.0);
  return 0.6 * clamp(wave * 0.7 + noise(p * vec2(26.0, 15.0)) * 0.3, 0.0, 1.0);
}
`;

/** Where a point of the picture comes from while the person is pulled into the portal in the middle. */
const INTO_PORTAL = `
float inPicture(vec2 at) { return step(0.0, at.x) * step(at.x, 1.0) * step(0.0, at.y) * step(at.y, 1.0); }
vec2 intoPortal(vec2 at, float progress) {
  float k = progress * progress;
  vec2 d = (at - 0.5) / max(1e-3, 1.0 - k);
  float turn = k * 5.0 * (1.0 - smoothstep(0.0, 1.2, length(d)));
  return 0.5 + mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * d;
}
`;

/**
 * out = mix(live, room, region * hidden). `hidden` depends only on the progress of the transition
 * (0 = visible, 1 = gone), so every return is the exact reverse of the vanish.
 */
export const COMPOSITE = `${HEAD}${NOISE}${ROOM}${DUST}${INTO_PORTAL}
uniform sampler2D frame, mask, tight, seam, whole;
uniform int transition;
// clean: how far the whole person is taken out, whatever the mode, because an effect draws them itself.
uniform float clean;
uniform float progress, strength, tint, refraction, time, shift;
uniform vec2 dustGrid;

void main() {
  vec3 live = texture(frame, uv).rgb;
  float m = texture(mask, uv).r;
  float hidden = smoothstep(0.0, 1.0, progress);
  float bend = refraction * hidden;
  float glow = 0.0;

  if (transition == ${TRANSITION.shimmer}) {
    // First the air starts to ripple around the body, then the body fades into it.
    hidden = smoothstep(0.4, 1.0, progress);
    bend = max(refraction * hidden, smoothstep(0.0, 0.4, progress) * (1.0 - smoothstep(0.75, 1.0, progress)));
  } else if (transition == ${TRANSITION.dust}) {
    hidden = step(dustTime((floor(uv * dustGrid) + 0.5) / dustGrid), progress - 1e-4);
  } else if (transition == ${TRANSITION.sparkle}) {
    hidden = smoothstep(0.25, 0.7, progress);
  } else if (transition == ${TRANSITION.glitch}) {
    // A torn scanline front runs down the picture, with colour channels split around it.
    float row = floor(uv.y * 45.0);
    float front = progress * 1.4 - 0.2 + (hash(vec2(row, floor(time * 20.0))) - 0.5) * 0.18;
    hidden = step(uv.y, front);
    float torn = m * (1.0 - smoothstep(0.0, 0.16, abs(uv.y - front))) * step(0.001, progress) * step(progress, 0.999);
    float slide = (hash(vec2(row, floor(time * 24.0) + 7.0)) - 0.5) * 0.12 * torn;
    live = vec3(texture(frame, uv + vec2(slide + 0.012 * torn, 0)).r, texture(frame, uv + vec2(slide, 0)).g,
                texture(frame, uv + vec2(slide - 0.012 * torn, 0)).b) + torn * 0.12 * step(0.5, fract(uv.y * 180.0));
  } else if (transition == ${TRANSITION.teleport}) {
    hidden = smoothstep(0.2, 0.35, progress);
    glow = m * (1.0 - smoothstep(0.0, 0.16, abs(progress - 0.25)));
  } else if (transition == ${TRANSITION.portal}) {
    // The person is drawn below, on their way into the portal.
    hidden = step(0.001, progress);
  }

  // Heat-haze refraction: the room is bent along the mask's slope, most at the outline.
  vec3 room;
  if (bend > 0.001 && m > 0.002) {
    vec2 px = 3.0 / vec2(textureSize(mask, 0));
    vec2 slope = vec2(texture(mask, uv + vec2(px.x, 0)).r - texture(mask, uv - vec2(px.x, 0)).r,
                      texture(mask, uv + vec2(0, px.y)).r - texture(mask, uv - vec2(0, px.y)).r);
    vec2 ripple = vec2(noise(uv * 14.0 + time * 0.9), noise(uv * 14.0 - time * 0.8 + 40.0)) - 0.5;
    vec2 at = bend * (slope * 0.035 * (0.6 + noise(uv * 9.0 + time)) + ripple * 0.022 * m);
    // Slightly different bends for red and blue, like a real lens edge.
    room = vec3(roomAt(uv + at * 1.25).r, roomAt(uv + at).g, roomAt(uv + at * 0.75).b);
    room += bend * 0.10 * length(slope);
  } else room = roomAt(uv);
  if (m > 0.0 || clean > 0.0) room += texture(seam, uv).rgb;

  live = mix(live, live * vec3(0.8, 0.98, 1.2), m * tint * hidden);
  vec3 c = mix(live, room, max(m * hidden * strength, texture(whole, uv).r * clean));

  if (abs(shift) > 0.001) {
    // Teleported: the same person, cut out along the tight mask, drawn somewhere else.
    vec2 from = uv - vec2(shift, 0.0);
    float inside = step(0.0, from.x) * step(from.x, 1.0);
    c = mix(c, texture(frame, from).rgb, texture(tight, from).r * inside * smoothstep(0.65, 0.8, progress));
    glow += texture(mask, from).r * inside * (1.0 - smoothstep(0.0, 0.16, abs(progress - 0.75)));
  }
  if (transition == ${TRANSITION.portal} && progress > 0.001 && progress < 0.999) {
    vec2 from = intoPortal(uv, progress);
    c = mix(c, texture(frame, from).rgb, texture(tight, from).r * inPicture(from));
  }
  o = vec4(c + vec3(0.85, 0.92, 1.0) * glow, 1.0);
}`;

/** The person alone, as far as COMPOSITE shows them, for effects that draw behind or instead of them. */
export const CUT = `${HEAD}${NOISE}${DUST}${INTO_PORTAL}
uniform sampler2D frame, mask, body, raw;
uniform int transition;
uniform float progress, strength, shift, tint;
uniform vec2 dustGrid;
void main() {
  float m = texture(mask, uv).r;
  float hidden = smoothstep(0.0, 1.0, progress);
  if (transition == ${TRANSITION.shimmer}) hidden = smoothstep(0.4, 1.0, progress);
  else if (transition == ${TRANSITION.dust}) hidden = step(dustTime((floor(uv * dustGrid) + 0.5) / dustGrid), progress - 1e-4);
  else if (transition == ${TRANSITION.sparkle}) hidden = smoothstep(0.25, 0.7, progress);
  else if (transition == ${TRANSITION.teleport}) hidden = smoothstep(0.2, 0.35, progress);
  else if (transition == ${TRANSITION.portal}) hidden = step(0.001, progress);
  vec3 c = texture(frame, uv).rgb;
  c = mix(c, c * vec3(0.8, 0.98, 1.2), m * tint * hidden);
  // Narrower than the mask that hides, so no rim of the real background comes along.
  // The fine mask follows colour, so a white cuff can fall out of it; the plain one fills such holes.
  float whole = max(smoothstep(0.35, 0.9, texture(body, uv).r), smoothstep(0.8, 0.97, texture(raw, uv).r));
  float a = whole * (1.0 - m * hidden * strength);
  vec2 from = uv;
  float moved = 0.0;
  if (abs(shift) > 0.001) {
    from = uv - vec2(shift, 0.0);
    moved = smoothstep(0.65, 0.8, progress);
  } else if (transition == ${TRANSITION.portal} && progress > 0.001 && progress < 0.999) {
    from = intoPortal(uv, progress);
    moved = 1.0;
  }
  moved *= smoothstep(0.35, 0.9, texture(body, from).r) * inPicture(from);
  o = vec4(mix(c, texture(frame, from).rgb, moved), max(a, moved));
}`;

/** The picture as it is. */
export const COPY = `${HEAD}
uniform sampler2D picture;
void main() { o = vec4(texture(picture, uv).rgb, 1.0); }`;

/** Lays the cut-out person over the picture. */
export const OVER = `${HEAD}
uniform sampler2D scene, person;
void main() {
  vec4 p = texture(person, uv);
  o = vec4(mix(texture(scene, uv).rgb, p.rgb, p.a), 1.0);
}`;

/** A picture with premultiplied colours, to be blended over another one. */
export const LAY = `${HEAD}
uniform sampler2D picture;
uniform float alpha;
void main() { o = texture(picture, uv) * alpha; }`;

/** One step of a slow change from one picture to another, both as (colour * alpha, alpha). */
export const CHANGE = `${HEAD}
uniform sampler2D from, to;
uniform float amount;
void main() {
  vec4 c = texture(to, uv);
  o = mix(texture(from, uv), vec4(c.rgb * c.a, c.a), amount);
}`;

/** One textured rectangle, for emoji, text and stickers. */
export const SPRITE_VERTEX = `#version 300 es
uniform vec4 box;  // middle, then half of the size, as fractions of the picture
uniform float turn, aspect;
out vec2 at;
void main() {
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  at = corner * 0.5 + 0.5;
  vec2 p = corner * box.zw * vec2(aspect, 1.0);
  p = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * p;
  p = box.xy + p / vec2(aspect, 1.0);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;
export const SPRITE_FRAGMENT = `#version 300 es
precision mediump float;
uniform sampler2D picture;
uniform float alpha;
in vec2 at;
out vec4 o;
void main() { o = texture(picture, at) * alpha; }`;

/**
 * Dust and sparkles are computed from the transition's progress alone, with no simulation state. That
 * is what lets the dust fly back together exactly. Each point owns one cell of the picture.
 */
export const DUST_VERTEX = `#version 300 es
precision highp float;
${NOISE}${DUST}
uniform sampler2D frame, mask;
uniform vec2 grid, canvas;
uniform float progress, upright;
out vec4 colour;
void main() {
  vec2 cell = vec2(gl_VertexID % int(grid.x), gl_VertexID / int(grid.x));
  vec2 p = (cell + 0.5) / grid;
  float age = (progress - dustTime(p)) / 0.4;
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);  // off screen unless alive
  gl_PointSize = 1.0;
  colour = vec4(0);
  if (age <= 0.0 || age >= 1.0 || textureLod(mask, p, 0.0).r < 0.5) return;
  float r = hash(cell), s = hash(cell + 17.0);
  float a = age * age * (0.4 + 0.6 * age);
  vec2 curl = vec2(noise(p * 7.0 + age * 2.0), noise(p * 7.0 - age * 2.0 + 31.0)) - 0.5;
  vec2 at = p + vec2(0.10 + 0.22 * r, -0.05 - 0.24 * s) * a + curl * 0.22 * a;
  gl_Position = vec4(at.x * 2.0 - 1.0, (1.0 - at.y * 2.0) * upright, 0.0, 1.0);
  gl_PointSize = max(1.0, canvas.x / grid.x * mix(1.5, 0.5, age));
  colour = vec4(textureLod(frame, p, 0.0).rgb, 1.0 - age * age);
}`;
export const DUST_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 colour;
out vec4 o;
void main() {
  if (length(gl_PointCoord - 0.5) > 0.5) discard;
  o = colour;
}`;

/** Four-pointed stars along the outline, each with its own moment and drift. */
export const SPARKLE_VERTEX = `#version 300 es
precision highp float;
${NOISE}
uniform sampler2D mask;
uniform vec2 grid, canvas;
uniform float progress, time, upright;
out vec4 colour;
void main() {
  vec2 cell = vec2(gl_VertexID % int(grid.x), gl_VertexID / int(grid.x));
  float r = hash(cell + floor(time * 0.5)), s = hash(cell + 9.0);
  vec2 p = (cell + 0.5) / grid;
  float m = textureLod(mask, p, 0.0).r;
  float age = (progress - s * 0.5) / 0.5;
  gl_Position = vec4(2.0, 2.0, 0.0, 1.0);
  gl_PointSize = 1.0;
  colour = vec4(0);
  // The soft edge of the mask is the outline; a few also appear inside.
  bool edge = m > 0.08 && m < 0.92;
  if (age <= 0.0 || age >= 1.0 || r < (edge ? 0.55 : m > 0.5 ? 0.985 : 1.1)) return;
  vec2 at = p + vec2(hash(cell + 3.0) - 0.5, -0.6 * hash(cell + 5.0)) * 0.14 * age;
  gl_Position = vec4(at.x * 2.0 - 1.0, (1.0 - at.y * 2.0) * upright, 0.0, 1.0);
  gl_PointSize = canvas.y * (0.012 + 0.03 * s) * sin(3.1416 * age);
  colour = vec4(mix(vec3(1.0, 0.85, 0.5), vec3(0.8, 0.9, 1.0), s), sin(3.1416 * age));
}`;
export const SPARKLE_FRAGMENT = `#version 300 es
precision mediump float;
in vec4 colour;
out vec4 o;
void main() {
  vec2 d = abs(gl_PointCoord - 0.5) * 2.0;
  float star = max(0.0, 1.0 - d.x * 1.02) * max(0.0, 1.0 - d.y * 1.02);
  o = vec4(colour.rgb, colour.a * clamp(star * star * 0.06 / (d.x * d.y + 0.03), 0.0, 1.0));
}`;
