// Pictures are rows of pixels, each with all its channels side by side.
@inline function act(v: v128): v128 {
  const n = f32x4.mul(v, f32x4.splat(0.2)); const r = v128.bitselect(n, v, f32x4.lt(v, f32x4.splat(0)));
  return f32x4.max(f32x4.min(f32x4.mul(r, f32x4.splat(1.4142135)), f32x4.splat(256)), f32x4.splat(-256));
}
export function room(bytes: usize): usize { const p = (memory.size() << 16) as usize; memory.grow(((bytes + 65535) >>> 16) as i32); return p; }
/** Every channel out is a mix of all channels in. Weights lie in blocks of 8 outputs. */
export function mix(a: usize, o: usize, n: i32, ci: i32, co: i32, w: usize): void {
  const ai = (ci as usize) << 2, oi = (co as usize) << 2;
  for (let p = 0; p < n; p += 4) {
    const a0 = a + p * ai, a1 = a0 + ai, a2 = a1 + ai, a3 = a2 + ai; const o0 = o + p * oi;
    for (let b = 0; b < co; b += 8) {
      let k = w + ((b * ci) << 2);
      let s0 = f32x4.splat(0), s1 = s0, s2 = s0, s3 = s0, s4 = s0, s5 = s0, s6 = s0, s7 = s0;
      for (let c: usize = 0; c < ai; c += 4) {
        const x = v128.load(k), y = v128.load(k, 16); k += 32;
        let v = v128.load32_splat(a0 + c); s0 = f32x4.add(s0, f32x4.mul(v, x)); s1 = f32x4.add(s1, f32x4.mul(v, y));
        v = v128.load32_splat(a1 + c); s2 = f32x4.add(s2, f32x4.mul(v, x)); s3 = f32x4.add(s3, f32x4.mul(v, y));
        v = v128.load32_splat(a2 + c); s4 = f32x4.add(s4, f32x4.mul(v, x)); s5 = f32x4.add(s5, f32x4.mul(v, y));
        v = v128.load32_splat(a3 + c); s6 = f32x4.add(s6, f32x4.mul(v, x)); s7 = f32x4.add(s7, f32x4.mul(v, y));
      }
      let q = o0 + (b << 2); v128.store(q, s0); v128.store(q, s1, 16); q += oi; v128.store(q, s2); v128.store(q, s3, 16); q += oi; v128.store(q, s4); v128.store(q, s5, 16); q += oi; v128.store(q, s6); v128.store(q, s7, 16);
    }
  }
}
/** Each channel by itself, 3x3, then the bend. w = 9 rows of ch, b = ch. */
export function near(a: usize, o: usize, s: i32, ch: i32, w: usize, b: usize): void {
  const cb = (ch as usize) << 2, row = cb * s;
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const at = a + y * row + x * cb, to = o + y * row + x * cb; memory.copy(to, b, cb);
    for (let j = -1; j <= 1; j++) { if (y + j < 0 || y + j >= s) continue; for (let i = -1; i <= 1; i++) { if (x + i < 0 || x + i >= s) continue;
      const f = at + j * (row as i32) + i * (cb as i32), k = w + ((j + 1) * 3 + i + 1) * cb;
      for (let c: usize = 0; c < cb; c += 16) v128.store(to + c, f32x4.add(v128.load(to + c), f32x4.mul(v128.load(f + c), v128.load(k + c)))); } }
    for (let c: usize = 0; c < cb; c += 16) v128.store(to + c, act(v128.load(to + c)));
  }
}
/** Half the size: 1 3 3 1 both ways. */
export function down(a: usize, o: usize, s: i32, ch: i32): void {
  const cb = (ch as usize) << 2, h = s >> 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < h; x++) { const to = o + ((y * h + x) as usize) * cb; memory.fill(to, 0, cb);
    for (let j = -1; j < 3; j++) { const v = y * 2 + j; if (v < 0 || v >= s) continue; for (let i = -1; i < 3; i++) { const u = x * 2 + i; if (u < 0 || u >= s) continue;
      const k = f32x4.splat(((j == 0 || j == 1 ? 3 : 1) * (i == 0 || i == 1 ? 3 : 1)) as f32 / 64), f = a + ((v * s + u) as usize) * cb;
      for (let c: usize = 0; c < cb; c += 16) v128.store(to + c, f32x4.add(v128.load(to + c), f32x4.mul(v128.load(f + c), k))); } } }
}
/** Twice the size, from s to 2s. ch a multiple of 4. */
export function up(a: usize, o: usize, s: i32, ch: i32): void {
  const cb = (ch as usize) << 2, d = s * 2;
  for (let y = 0; y < d; y++) for (let x = 0; x < d; x++) { const to = o + ((y * d + x) as usize) * cb; memory.fill(to, 0, cb);
    const y0 = y >> 1, y1 = y & 1 ? y0 + 1 : y0 - 1, x0 = x >> 1, x1 = x & 1 ? x0 + 1 : x0 - 1;
    for (let j = 0; j < 2; j++) { const v = j ? y1 : y0; if (v < 0 || v >= s) continue; for (let i = 0; i < 2; i++) { const u = i ? x1 : x0; if (u < 0 || u >= s) continue;
      const k = f32x4.splat(((j ? 1 : 3) * (i ? 1 : 3)) as f32 / 16), f = a + ((v * s + u) as usize) * cb;
      for (let c: usize = 0; c < cb; c += 16) v128.store(to + c, f32x4.add(v128.load(to + c), f32x4.mul(v128.load(f + c), k))); } } }
}
/** Adds a grain per pixel (g = 0: none), bends, and adds the picture `e` (0: none). */
export function bend(a: usize, n: i32, ch: i32, g: usize, e: usize): void {
  const cb = (ch as usize) << 2;
  for (let p = 0; p < n; p++) { const r = f32x4.splat(g ? load<f32>(g + ((p as usize) << 2)) : 0), at = a + (p as usize) * cb;
    for (let c: usize = 0; c < cb; c += 16) { let v = act(f32x4.add(v128.load(at + c), r)); if (e) v = f32x4.add(v, v128.load(e + (p as usize) * cb + c)); v128.store(at + c, v); } }
}
export function add(a: usize, b: usize, n: i32): void { for (let c: usize = 0; c < (n as usize) << 2; c += 16) v128.store(a + c, f32x4.add(v128.load(a + c), v128.load(b + c))); }
