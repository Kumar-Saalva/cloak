/** Frame source and sink, with a canvas fallback for browsers lacking the insertable-streams API. */
export interface FrameIo {
  track: MediaStreamTrack;
  /** Resolves to null once the camera ends. The caller owns (and must close) the frame. */
  read(): Promise<VideoFrame | null>;
  /** Takes ownership of the frame. Returns false once nobody consumes the output track any more. */
  write(frame: VideoFrame): Promise<boolean>;
  /** Ends the output track. */
  close(): void;
}

export function openIo(real: MediaStreamTrack): FrameIo {
  return 'MediaStreamTrackProcessor' in window && 'MediaStreamTrackGenerator' in window
    ? streamIo(real)
    : canvasIo(real);
}

function streamIo(real: MediaStreamTrack): FrameIo {
  const generator = new MediaStreamTrackGenerator({ kind: 'video' });
  const processor = new MediaStreamTrackProcessor({ track: real as MediaStreamVideoTrack });
  const reader = processor.readable.getReader();
  const writer = generator.writable.getWriter();
  writer.closed.catch(() => undefined);
  return {
    track: generator,
    read: async () => (await reader.read()).value ?? null,
    async write(frame) {
      try {
        // Rejects once the generator and every clone of it have been stopped.
        await writer.write(frame);
        return true;
      } catch {
        frame.close();
        return false;
      }
    },
    close: () => {
      // A frame may still be waiting to be read.
      void reader.cancel().catch(() => undefined);
      void writer.close().catch(() => undefined);
    },
  };
}

function canvasIo(real: MediaStreamTrack): FrameIo {
  const canvas = document.createElement('canvas');
  const g = canvas.getContext('2d', { alpha: false });
  const track = canvas.captureStream(30).getVideoTracks()[0];
  if (!g || !track) throw new Error('canvas capture unavailable');
  const video = document.createElement('video');
  video.muted = true;
  video.srcObject = new MediaStream([real]);
  void video.play();
  return {
    track,
    read: () =>
      new Promise((resolve) => {
        if (real.readyState === 'ended') return resolve(null);
        const ended = (): void => resolve(null);
        real.addEventListener('ended', ended, { once: true });
        video.requestVideoFrameCallback((_, meta) => {
          real.removeEventListener('ended', ended);
          resolve(new VideoFrame(video, { timestamp: Math.round(meta.mediaTime * 1e6) }));
        });
      }),
    write(frame) {
      if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
        canvas.width = frame.displayWidth;
        canvas.height = frame.displayHeight;
      }
      g.drawImage(frame, 0, 0);
      frame.close();
      return Promise.resolve(track.readyState === 'live');
    },
    close: () => track.stop(),
  };
}
