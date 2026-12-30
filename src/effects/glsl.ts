import { NOISE } from '../gl/shaders';

/**
 * Starts every effect's fragment shader. `uv` runs from the top left; `p` in the helpers is `uv` with x
 * stretched so that distances are the same in both directions.
 */
export const PRELUDE = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 o;
uniform sampler2D scene, person;
uniform float amount, time, aspect;
uniform vec2 size;
${NOISE}
vec2 square(vec2 at) { return vec2(at.x * aspect, at.y); }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.0; a *= 0.5; }
  return v;
}
`;

/** Keeps the picture and mixes a filter in: `vec3 filtered(vec3 c)` is all that a simple filter needs. */
export const filter = (body: string): string => `${PRELUDE}${body}
void main() {
  vec3 c = texture(scene, uv).rgb;
  o = vec4(mix(c, clamp(filtered(c), 0.0, 1.0), amount), 1.0);
}`;

/** Shared by all point effects: places a point given in picture coordinates. */
export const POINT_PRELUDE = `#version 300 es
precision highp float;
uniform float amount, time, aspect;
uniform vec2 size;
out vec4 colour;
flat out float kind;
out float turn;
${NOISE}
void put(vec2 at, float pixels, vec4 c) {
  gl_Position = vec4(at.x * 2.0 - 1.0, at.y * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = max(1.0, pixels);
  colour = c;
}
void hide() { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); gl_PointSize = 1.0; colour = vec4(0); }
vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 0.667, 0.333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
`;

export const POINT_FRAGMENT_PRELUDE = `#version 300 es
precision mediump float;
in vec4 colour;
flat in float kind;
in float turn;
out vec4 o;
`;

/** #rrggbb as three numbers from 0 to 1. */
export function rgb(colour: unknown): [number, number, number] {
  const n = parseInt(String(colour).replace('#', ''), 16);
  if (Number.isNaN(n)) return [1, 1, 1];
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
