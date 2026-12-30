// Turns the ONNX file of MI-GAN into the small file that src/ml/painter.ts reads: only the numbers, in the order
// of use. Mixes of channels take 8 bits with a scale for each output, the rest 16 or 8.

/** The few parts of the ONNX format that are needed: numbers with names, and what each step takes and gives. */
function read(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const text = new TextDecoder();
  /** The fields of one protobuf message, as [number, value] with parts of the file as {at, end}. */
  const fields = function* ({ at, end }) {
    const varint = () => {
      let [value, by] = [0, 1];
      for (;;) {
        const b = bytes[at++];
        value += (b & 127) * by;
        if (b < 128) return value;
        by *= 128;
      }
    };
    while (at < end) {
      const key = varint();
      const [field, kind] = [Math.floor(key / 8), key % 8];
      if (kind === 0) yield [field, varint()];
      else if (kind === 2) {
        const length = varint();
        yield [field, { at, end: at + length }];
        at += length;
      } else {
        yield [field, { at, end: at + (kind === 1 ? 8 : 4) }];
        at += kind === 1 ? 8 : 4;
      }
    }
  };
  const string = ({ at, end }) => text.decode(bytes.subarray(at, end));
  const tensor = (part) => {
    const t = { dims: [], name: '', type: 0, raw: null, floats: [] };
    for (const [field, v] of fields(part)) {
      if (field === 1) {
        if (typeof v === 'number') t.dims.push(v);
        else {
          let { at } = v;
          while (at < v.end) {
            let [n, by] = [0, 1];
            for (;;) {
              const b = bytes[at++];
              n += (b & 127) * by;
              if (b < 128) break;
              by *= 128;
            }
            t.dims.push(n);
          }
        }
      } else if (field === 2) t.type = v;
      else if (field === 4)
        for (let { at } = v; at < v.end; at += 4) t.floats.push(view.getFloat32(at, true));
      else if (field === 8) t.name = string(v);
      else if (field === 9) t.raw = v;
    }
    if (t.type !== 1) return null;
    const data = t.raw
      ? Float32Array.from({ length: (t.raw.end - t.raw.at) / 4 }, (_, i) =>
          view.getFloat32(t.raw.at + i * 4, true),
        )
      : Float32Array.from(t.floats);
    return { name: t.name, dims: t.dims, data };
  };
  const numbers = new Map();
  const steps = [];
  for (const [field, graph] of fields({ at: 0, end: bytes.length })) {
    if (field !== 7) continue;
    for (const [part, v] of fields(graph)) {
      if (part === 5) {
        const t = tensor(v);
        if (t) numbers.set(t.name, t);
      }
      if (part !== 1) continue;
      const step = { takes: [], gives: [], type: '', value: null };
      for (const [f, x] of fields(v)) {
        if (f === 1) step.takes.push(string(x));
        else if (f === 2) step.gives.push(string(x));
        else if (f === 4) step.type = string(x);
        else if (f === 5) for (const [g, y] of fields(x)) if (g === 5) step.value = tensor(y);
      }
      steps.push(step);
      if (step.type === 'Constant' && step.value) numbers.set(step.gives[0], step.value);
    }
  }
  return { numbers, steps };
}

/** To half precision, to the nearest, as numpy does it. */
const [f32, u32] = [new Float32Array(1), new Uint32Array(1)];
const bits = new Uint32Array(f32.buffer);
function half(v) {
  f32[0] = v;
  [u32[0]] = bits;
  const sign = (u32[0] >>> 16) & 0x8000;
  const size = Math.abs(f32[0]);
  if (size < 2 ** -14) return sign | even(size * 2 ** 24);
  const e = Math.floor(Math.log2(size));
  if (e > 15) throw new Error('too large for half precision');
  return sign | (((e + 15) << 10) + even((size / 2 ** e - 1) * 1024));
}
function even(v) {
  const low = Math.floor(v);
  const rest = v - low;
  return rest > 0.5 || (rest === 0.5 && low % 2) ? low + 1 : low;
}
const round = (v) => (v < 0 ? -even(-v) : even(v));

export function pack(onnx) {
  const { numbers, steps } = read(onnx);
  const get = (name) => {
    const t = numbers.get(name);
    if (!t) throw new Error(`the model has no ${name}`);
    return t;
  };
  const parts = [];
  const halves = (list) => parts.push(new Uint8Array(Uint16Array.from(list, half).buffer));
  const bytesOf = (list) => parts.push(new Uint8Array(Int8Array.from(list).buffer));
  const mix = (name) => {
    const { dims, data } = get(name);
    const [out, channels] = dims;
    const all = Math.ceil(out / 8) * 8;
    const scale = new Float32Array(all).fill(1e-9 / 127);
    for (let o = 0; o < out; o++) {
      let most = 1e-9;
      for (let c = 0; c < channels; c++) most = Math.max(most, Math.abs(data[o * channels + c]));
      scale[o] = most / 127;
    }
    parts.push(new Uint8Array(scale.buffer));
    const w = new Int8Array(all * channels);
    for (let i = 0, block = 0; block < all; block += 8)
      for (let c = 0; c < channels; c++)
        for (let j = 0; j < 8; j++, i++)
          if (block + j < out) w[i] = round(Math.fround(data[(block + j) * channels + c] / scale[block + j]));
    parts.push(new Uint8Array(w.buffer));
  };
  const near = (name) => {
    const { dims, data } = get(`${name}.weight`);
    const channels = dims[0];
    halves(
      Array.from({ length: 9 * channels }, (_, i) => data[(i % channels) * 9 + Math.floor(i / channels)]),
    );
    halves(get(`${name}.bias`).data);
  };
  /** The grain is a constant picture that is added after a mix. */
  const grain = (size, conv) => {
    const step = steps.find((s) => s.type === 'Add' && s.gives[0]?.includes(`/synthesis/b${size}/${conv}/`));
    const picture = step?.takes.map((t) => numbers.get(t)).find((t) => t?.data.length === size * size);
    if (!picture) throw new Error(`no grain for ${size} ${conv}`);
    const scale = Math.fround(picture.data.reduce((m, v) => Math.max(m, Math.abs(v)), 0) / 127);
    parts.push(new Uint8Array(Float32Array.of(scale).buffer));
    bytesOf(Array.from(picture.data, (v) => round(Math.fround(v / scale))));
  };
  const colour = (name) => {
    mix(`${name}.weight`);
    const bias = [...get(`${name}.bias`).data];
    halves(bias.length === 3 ? [...bias, 0, 0, 0, 0, 0] : bias);
  };

  const sizes = [512, 256, 128, 64, 32, 16, 8, 4];
  colour('model.encoder.b512.fromrgb');
  for (const size of sizes)
    for (const conv of ['conv1', 'conv2']) {
      near(`model.encoder.b${size}.${conv}.conv1`);
      mix(`model.encoder.b${size}.${conv}.conv2.weight`);
    }
  for (const size of sizes.toReversed()) {
    for (const conv of ['conv1', 'conv2']) {
      near(`model.synthesis.b${size}.${conv}.conv1`);
      mix(`model.synthesis.b${size}.${conv}.conv2.weight`);
      if (size > 4) grain(size, conv);
    }
    colour(`model.synthesis.b${size}.torgb`);
  }
  return Buffer.concat(parts);
}
