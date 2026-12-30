/** What the drawn head of tests/fixtures/head.mjpeg does. The clip repeats without a jump. */
export const SECONDS = 8;
const DEGREE = Math.PI / 180;
/** 0 to 1 and back within `length` seconds from `start`. */
const bump = (t, start, length) =>
  t > start && t < start + length ? Math.sin(((t - start) / length) * Math.PI) : 0;
/** Position and size in heights of the picture (the size per centimetre), angles in radians. */
export function headAt(t) {
  const turn = (2 * Math.PI * t) / SECONDS;
  return {
    x: 0.83 + 0.05 * Math.sin(turn),
    y: 0.42 + 0.015 * Math.sin(turn * 2),
    scale: 0.0205 + 0.0015 * Math.cos(turn),
    yaw: 28 * DEGREE * Math.sin(turn),
    pitch: 9 * DEGREE * Math.sin(turn * 2 + 1),
    roll: 8 * DEGREE * Math.sin(turn + 0.8),
    blink: bump(t, 1.2, 0.2) + bump(t, 1.6, 0.2),
    jaw: Math.min(1, 1.6 * bump(t, 4.6, 1.6)),
    brow: Math.min(1, 1.6 * bump(t, 6.6, 1)),
  };
}
