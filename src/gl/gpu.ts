import { LAY, SPRITE_FRAGMENT, SPRITE_VERTEX, VERTEX } from './shaders';

export interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
  w: number;
  h: number;
}
/** A number or vector is a float uniform; `{ int }` is an integer one. */
export type Uniform = number | number[] | { int: number } | { vec4s: Float32Array };
export type Uniforms = Record<string, Uniform>;
export type Textures = Record<string, WebGLTexture>;

export interface Format {
  internal: number;
  format: number;
  type: number;
}

/** Triangles in the memory of the graphics chip. */
export interface Mesh {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
  /** Corners to draw. */
  count: number;
  indexed: boolean;
}
/** Part of a picture in pixels: left, top, width, height. */
export type Box = [x: number, y: number, w: number, h: number];

/** The small part of WebGL2 that Cloak needs, on one canvas. */
export class Gpu {
  readonly canvas = new OffscreenCanvas(2, 2);
  readonly gl: WebGL2RenderingContext;
  /** One channel, 8 bit: masks. */
  readonly R8: Format;
  readonly RGBA8: Format;
  /** Half floats let slow averages converge. 8 bit still works where they cannot be rendered to. */
  readonly COLOUR: Format;
  private readonly programs = new Map<string, WebGLProgram>();
  private readonly compiling = new Map<string, WebGLProgram>();
  private readonly parallel: { COMPLETION_STATUS_KHR: number } | null;
  private readonly locations = new Map<string, WebGLUniformLocation | null>();

  constructor() {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.parallel = gl.getExtension('KHR_parallel_shader_compile');
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.R8 = { internal: gl.R8, format: gl.RED, type: gl.UNSIGNED_BYTE };
    this.RGBA8 = { internal: gl.RGBA8, format: gl.RGBA, type: gl.UNSIGNED_BYTE };
    const half = gl.getExtension('EXT_color_buffer_float') ?? gl.getExtension('EXT_color_buffer_half_float');
    this.COLOUR = half ? { internal: gl.RGBA16F, format: gl.RGBA, type: gl.HALF_FLOAT } : this.RGBA8;
  }

  texture(mipmaps = false): WebGLTexture {
    const { gl } = this;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Uploads bytes with 1, 2 or 4 channels. */
  upload(
    tex: WebGLTexture,
    w: number,
    h: number,
    channels: 1 | 2 | 4,
    data: Uint8Array,
    mipmaps = false,
  ): void {
    const { gl } = this;
    const internal = channels === 1 ? gl.R8 : channels === 2 ? gl.RG8 : gl.RGBA8;
    const format = channels === 1 ? gl.RED : channels === 2 ? gl.RG : gl.RGBA;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, gl.UNSIGNED_BYTE, data);
    if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Render targets of the given size: the current ones if they still fit, or else new, cleared ones. */
  targets(current: Target[], count: number, w: number, h: number, f: Format, mipmaps = false): Target[] {
    if (current.length === count && current[0]?.w === w && current[0].h === h) return current;
    const { gl } = this;
    this.release(current);
    return Array.from({ length: count }, () => {
      const tex = this.texture(mipmaps);
      gl.texImage2D(gl.TEXTURE_2D, 0, f.internal, w, h, 0, f.format, f.type, null);
      // Mip levels must exist before the texture may be sampled at all.
      if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo, w, h };
    });
  }

  /** Reads a target back without waiting for the graphics chip. */
  async readSoon({ fbo, w, h }: Target): Promise<Uint8Array<ArrayBuffer>> {
    const { gl } = this;
    const pack = gl.createBuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    while (fence && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED)
      await new Promise((r) => setTimeout(r, 4));
    if (gl.isContextLost()) throw new Error('WebGL context lost');
    gl.deleteSync(fence);
    const out = new Uint8Array(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.deleteBuffer(pack);
    return out;
  }

  mipmaps(t: Target): void {
    this.gl.bindTexture(this.gl.TEXTURE_2D, t.tex);
    this.gl.generateMipmap(this.gl.TEXTURE_2D);
  }

  /** Runs a fragment shader over a whole target, or over the canvas when `target` is null. */
  pass(fragment: string, target: Target | null, textures: Textures, uniforms: Uniforms): void {
    this.use(VERTEX, fragment, target, textures, { ...uniforms, flip: target ? 0 : 1 });
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
  }

  /** Draws blended points over a target, or the canvas; the vertex shader places them by gl_VertexID. */
  points(
    vertex: string,
    fragment: string,
    count: number,
    additive: boolean,
    textures: Textures,
    uniforms: Uniforms,
    target: Target | null = null,
  ): void {
    const { gl } = this;
    this.use(vertex, fragment, target, textures, { ...uniforms, upright: target ? -1 : 1 });
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, additive ? gl.ONE : gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.POINTS, 0, count);
    gl.disable(gl.BLEND);
  }

  /** Draws a picture with premultiplied colours. `box` is its middle and half its size, as fractions. */
  sprite(target: Target, picture: WebGLTexture, box: number[], turn: number, alpha: number): void {
    const { gl } = this;
    this.use(
      SPRITE_VERTEX,
      SPRITE_FRAGMENT,
      target,
      { picture },
      { box, turn, alpha, aspect: target.w / target.h },
    );
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disable(gl.BLEND);
  }

  /**
   * `streams` hold the numbers per corner, each with the sizes of its parts; the shader sees the parts as
   * locations 0, 1, 2 and so on.
   */
  mesh(streams: { data: Float32Array; sizes: number[] }[], indices?: Uint16Array): Mesh {
    const { gl } = this;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    let location = 0;
    const buffers = streams.map(({ data, sizes }) => {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      const stride = sizes.reduce((a, b) => a + b, 0) * 4;
      let offset = 0;
      for (const size of sizes) {
        gl.enableVertexAttribArray(location);
        gl.vertexAttribPointer(location++, size, gl.FLOAT, false, stride, offset);
        offset += size * 4;
      }
      return buffer;
    });
    const [first] = streams;
    let count = first ? first.data.length / first.sizes.reduce((a, b) => a + b, 0) : 0;
    if (indices) {
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
      buffers.push(buffer);
      count = indices.length;
    }
    gl.bindVertexArray(null);
    return { vao, buffers, count, indexed: indices !== undefined };
  }

  /** New numbers for one stream of a mesh. */
  remesh(mesh: Mesh, stream: number, data: Float32Array): void {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.buffers[stream] ?? null);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }

  dropMesh(mesh: Mesh): void {
    this.gl.deleteVertexArray(mesh.vao);
    for (const b of mesh.buffers) this.gl.deleteBuffer(b);
  }

  /**
   * `write`: 'depth' only hides what is behind it, 'colour' is solid, and 'glass' is seen through. 'most'
   * keeps the highest value where triangles overlap.
   */
  triangles(
    vertex: string,
    fragment: string,
    mesh: Mesh,
    target: Target,
    write: 'depth' | 'colour' | 'glass' | 'flat' | 'most',
    uniforms: Uniforms,
    textures: Textures = {},
  ): void {
    const { gl } = this;
    this.use(vertex, fragment, target, textures, uniforms);
    if (write === 'depth') gl.colorMask(false, false, false, false);
    if (write === 'glass') {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
    }
    if (write === 'most') {
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX);
    }
    gl.bindVertexArray(mesh.vao);
    if (mesh.indexed) gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
    else gl.drawArrays(gl.TRIANGLES, 0, mesh.count);
    gl.bindVertexArray(null);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }

  private solid: { target: Target; colour: WebGLRenderbuffer; depth: WebGLRenderbuffer } | null = null;

  /**
   * Draws solid things with depth and smooth edges, within `box`, into `out`. Outside of the box `out` keeps
   * whatever it had.
   */
  stage(out: Target, [x, y, w, h]: Box, draw: (to: Target) => void): void {
    const { gl } = this;
    if (this.solid?.target.w !== out.w || this.solid.target.h !== out.h) {
      this.dropStage();
      const samples = Math.min(4, Number(gl.getParameter(gl.MAX_SAMPLES)));
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      const make = (format: number, attachment: number): WebGLRenderbuffer => {
        const buffer = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, out.w, out.h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
        return buffer;
      };
      const colour = make(gl.RGBA8, gl.COLOR_ATTACHMENT0);
      const depth = make(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
      this.solid = { target: { tex: out.tex, fbo, w: out.w, h: out.h }, colour, depth };
    }
    const { target } = this.solid;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    draw(target);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.fbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, out.fbo);
    gl.blitFramebuffer(x, y, x + w, y + h, x, y, x + w, y + h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  dropStage(): void {
    if (!this.solid) return;
    this.gl.deleteFramebuffer(this.solid.target.fbo);
    this.gl.deleteRenderbuffer(this.solid.colour);
    this.gl.deleteRenderbuffer(this.solid.depth);
    this.solid = null;
  }

  /** Back to the state that every pass starts from, after one was cut short. */
  settle(): void {
    const { gl } = this;
    for (const what of [gl.BLEND, gl.SCISSOR_TEST, gl.DEPTH_TEST]) gl.disable(what);
    gl.blendEquation(gl.FUNC_ADD);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.bindVertexArray(null);
  }

  /** Lays part of a picture with premultiplied colours over the same part of a target. */
  lay(target: Target, picture: WebGLTexture, [x, y, w, h]: Box, alpha: number): void {
    const { gl } = this;
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, w, h);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.pass(LAY, target, { picture }, { alpha });
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
  }

  clear(t: Target): void {
    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, t.fbo);
    this.gl.clearColor(0, 0, 0, 0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  release(targets: Target[]): void {
    for (const t of targets) {
      this.gl.deleteTexture(t.tex);
      this.gl.deleteFramebuffer(t.fbo);
    }
  }

  /** Compiles in the background and tells whether that is done, so that no frame has to wait for it. */
  ready(vertex: string, fragment: string): boolean {
    const key = this.key(vertex, fragment);
    if (this.programs.has(key)) return true;
    const { gl } = this;
    let started = this.compiling.get(key);
    if (!started) this.compiling.set(key, (started = this.build(vertex, fragment)));
    if (this.parallel && !gl.getProgramParameter(started, this.parallel.COMPLETION_STATUS_KHR)) return false;
    this.program(key, vertex, fragment);
    return true;
  }

  /** Compiles ahead of time, since doing it at first use would stall the video. */
  compile(shaders: [vertex: string, fragment: string][]): void {
    for (const [vertex, fragment] of shaders) this.program(this.key(vertex, fragment), vertex, fragment);
  }

  private key(vertex: string, fragment: string): string {
    return vertex === VERTEX ? fragment : vertex + fragment;
  }

  private use(
    vertex: string,
    fragment: string,
    target: Target | null,
    textures: Textures,
    uniforms: Uniforms,
  ): void {
    const { gl } = this;
    const key = this.key(vertex, fragment);
    const program = this.program(key, vertex, fragment);
    const at = (name: string): WebGLUniformLocation | null => {
      const id = `${name}|${key}`;
      let found = this.locations.get(id);
      if (found === undefined) {
        found = gl.getUniformLocation(program, name);
        this.locations.set(id, found);
      }
      return found;
    };
    gl.useProgram(program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null);
    gl.viewport(0, 0, target?.w ?? this.canvas.width, target?.h ?? this.canvas.height);
    Object.entries(textures).forEach(([name, tex], unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(at(name), unit);
    });
    gl.activeTexture(gl.TEXTURE0);
    for (const [name, v] of Object.entries(uniforms)) {
      if (typeof v === 'number') gl.uniform1f(at(name), v);
      else if ('vec4s' in v) gl.uniform4fv(at(name), v.vec4s);
      else if (!Array.isArray(v)) gl.uniform1i(at(name), v.int);
      else if (v.length === 2) gl.uniform2fv(at(name), v);
      else if (v.length === 3) gl.uniform3fv(at(name), v);
      else gl.uniform4fv(at(name), v);
    }
  }

  private program(key: string, vertex: string, fragment: string): WebGLProgram {
    const cached = this.programs.get(key);
    if (cached) return cached;
    const { gl } = this;
    const program = this.compiling.get(key) ?? this.build(vertex, fragment);
    this.compiling.delete(key);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const logs = (gl.getAttachedShaders(program) ?? []).map((x) => gl.getShaderInfoLog(x) ?? '');
      throw new Error(`shader: ${logs.join('')}${gl.getProgramInfoLog(program) ?? 'context lost'}`);
    }
    this.programs.set(key, program);
    return program;
  }

  private build(vertex: string, fragment: string): WebGLProgram {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error('createShader failed');
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    return program;
  }
}
