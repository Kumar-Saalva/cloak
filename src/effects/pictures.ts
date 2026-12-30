import type { Gpu } from '../gl/gpu';
import type { PictureData } from '../shared/ml-protocol';
import type { Picture, PictureRequest } from './types';

const KEEP = 24;
/** Before asking again for something that could not be made. */
const RETRY_MS = 5000;

interface Entry {
  picture: Picture | null;
  release: () => void;
  used: number;
  failedAt: number;
}

/**
 * Pictures come from Cloak's hidden frame, because the emoji font and the user's own files live with the
 * extension. Each is asked for once and then stays on the graphics chip.
 */
export class Pictures {
  private readonly entries = new Map<string, Entry>();
  private gpu: Gpu | null = null;

  constructor(private readonly load: (request: PictureRequest) => Promise<PictureData | null>) {}

  get(gpu: Gpu, request: PictureRequest): Picture | null {
    // The textures of a lost context are gone with it, but videos would play on.
    if (gpu !== this.gpu) this.forget();
    this.gpu = gpu;
    const key = JSON.stringify(request);
    const now = performance.now();
    const known = this.entries.get(key);
    if (known) {
      known.used = now;
      if (!known.failedAt || now - known.failedAt < RETRY_MS) return known.picture;
    }
    const entry: Entry = { picture: null, release: () => undefined, used: now, failedAt: 0 };
    this.entries.set(key, entry);
    this.load(request).then(
      (data) => {
        if (!data || this.entries.get(key) !== entry || gpu.gl.isContextLost())
          entry.failedAt = performance.now();
        else Object.assign(entry, data.kind === 'video' ? fromVideo(gpu, data.file) : fromFrames(gpu, data));
      },
      () => (entry.failedAt = performance.now()),
    );
    this.trim();
    return null;
  }

  /** Stops all videos and gives back the memory. */
  forget(): void {
    for (const e of this.entries.values()) e.release();
    this.entries.clear();
  }

  private trim(): void {
    if (this.entries.size <= KEEP) return;
    const [oldest] = [...this.entries].sort((a, b) => a[1].used - b[1].used);
    oldest?.[1].release();
    if (oldest) this.entries.delete(oldest[0]);
  }
}

function fromFrames(
  gpu: Gpu,
  data: Extract<PictureData, { kind: 'frames' }>,
): Pick<Entry, 'picture' | 'release'> {
  const { gl } = gpu;
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  const textures = data.frames.map((f) => {
    const tex = gpu.texture(true);
    gpu.upload(tex, data.width, data.height, 4, f.rgba, true);
    return tex;
  });
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  const total = data.frames.reduce((s, f) => s + f.ms, 0);
  return {
    release: () => textures.forEach((t) => gl.deleteTexture(t)),
    picture: {
      width: data.width,
      height: data.height,
      texture(t) {
        let left = (t * 1000) % Math.max(1, total);
        const i = data.frames.findIndex((f) => (left -= f.ms) < 0);
        return textures[Math.max(0, i)] as WebGLTexture;
      },
    },
  };
}

/** Plays in a detached element, muted and looping. */
function fromVideo(gpu: Gpu, file: Blob): Pick<Entry, 'picture' | 'release'> {
  const { gl } = gpu;
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  video.muted = video.loop = video.playsInline = true;
  video.src = url;
  void video.play().catch(() => undefined);
  const tex = gpu.texture();
  gpu.upload(tex, 1, 1, 4, new Uint8Array([0, 0, 0, 255]));
  let shown = -1;
  return {
    release: () => {
      video.pause();
      video.removeAttribute('src');
      URL.revokeObjectURL(url);
      gl.deleteTexture(tex);
    },
    picture: {
      get width() {
        return video.videoWidth || 16;
      },
      get height() {
        return video.videoHeight || 9;
      },
      texture() {
        if (video.readyState >= 2 && video.currentTime !== shown) {
          shown = video.currentTime;
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        }
        return tex;
      },
    },
  };
}
