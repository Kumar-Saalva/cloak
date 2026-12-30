import { MicPipeline } from '../src/audio/mic-pipeline';
import { installTrackGroups, trackGroup } from '../src/audio/track-group';
import { Controller } from '../src/pipeline/controller';
import {
  CLOAK_CAMERA_ID,
  CLOAK_GROUP_ID,
  CLOAK_MIC_ID,
  resolveRequest,
  type Resolved,
} from '../src/pipeline/devices';
import { VideoPipeline } from '../src/pipeline/video-pipeline';
import { exposeDebug } from '../src/shared/debug';
import { pageChannel } from '../src/shared/channel';
import type { BridgeMessage, HookMessage } from '../src/shared/types';

const CAMERA = { label: 'Cloak Camera', deviceId: CLOAK_CAMERA_ID, groupId: CLOAK_GROUP_ID };
const MIC = { label: 'Cloak Mic', deviceId: CLOAK_MIC_ID, groupId: CLOAK_GROUP_ID };
/** Never hold up Meet's camera for longer than this if settings do not arrive. */
const SETTINGS_WAIT_MS = 1000;

function virtualDevice(kind: MediaDeviceKind, id: typeof CAMERA, named: boolean): MediaDeviceInfo {
  // Labels stay hidden until permission is granted, as for real devices.
  const info = { kind, ...id, label: named ? id.label : '' };
  const props = Object.fromEntries(
    Object.entries({ ...info, toJSON: () => info, getCapabilities: () => ({}) }).map(([k, value]) => [
      k,
      { value, enumerable: true },
    ]),
  );
  return Object.create(InputDeviceInfo.prototype, props) as MediaDeviceInfo;
}

/** MAIN world, document_start: substitutes the camera and mic that Meet receives. */
export default defineContentScript({
  matches: ['https://meet.google.com/*'],
  runAt: 'document_start',
  world: 'MAIN',
  main() {
    if (!('mediaDevices' in navigator)) return;
    const post = pageChannel<BridgeMessage>('hook', (m, port) => cloak.receive(m, port));
    const cloak = new Controller((m: HookMessage) => post(m));
    installTrackGroups();
    cloak.callAudio.install();
    exposeDebug({ cloak });

    const proto = MediaDevices.prototype;
    const realGet = proto.getUserMedia;
    const realList = proto.enumerateDevices;
    const native = (c: MediaStreamConstraints): Promise<MediaStream> =>
      Reflect.apply(realGet, navigator.mediaDevices, [c]);

    cloak.openMic = async (raw = false) => {
      const id = cloak.settings.micId || cloak.meetMic;
      const audio: MediaTrackConstraints = id ? { deviceId: { ideal: id } } : {};
      // Noise suppression treats a finger snap as noise.
      if (raw) audio.noiseSuppression = audio.echoCancellation = audio.autoGainControl = false;
      const s = await native({ audio });
      const track = s.getAudioTracks()[0];
      if (!track) throw new Error('no microphone');
      return track;
    };

    const settled = (): Promise<unknown> =>
      Promise.race([cloak.settingsReady, new Promise((r) => setTimeout(r, SETTINGS_WAIT_MS))]);

    async function getMedia(self: MediaDevices, asked: MediaStreamConstraints): Promise<MediaStream> {
      await settled();
      const { cameraMode, cameraId, micId } = cloak.settings;
      const video = resolveRequest(asked.video, cameraMode, CLOAK_CAMERA_ID, cameraId);
      const audio = resolveRequest(asked.audio, cameraMode, CLOAK_MIC_ID, micId);
      const get = (v: Resolved, a: Resolved): Promise<MediaStream> =>
        Reflect.apply(realGet, self, [{ ...asked, video: v.constraints, audio: a.constraints }]);
      let stream: MediaStream;
      try {
        stream = await get(video, audio);
      } catch (e) {
        // The chosen real device may be unplugged; any other one beats no video.
        const missing =
          e instanceof DOMException && ['OverconstrainedError', 'NotFoundError'].includes(e.name);
        if (!missing || !((video.virtual && cameraId) || (audio.virtual && micId))) throw e;
        stream = await get(
          resolveRequest(asked.video, cameraMode, CLOAK_CAMERA_ID, null),
          resolveRequest(asked.audio, cameraMode, CLOAK_MIC_ID, null),
        );
      }
      const mic = stream.getAudioTracks()[0]?.getSettings().deviceId;
      if (mic) cloak.useMic(mic);
      if (!video.process && !audio.process) return stream;

      const tracks = stream.getTracks().map((track) => {
        const camera = track.kind === 'video';
        const how = camera ? video : audio;
        const requested = camera ? asked.video : asked.audio;
        if (!how.process) return track;
        const constraints = typeof requested === 'object' ? requested : undefined;
        try {
          if (camera) {
            const p = new VideoPipeline(track, constraints, how.virtual ? CAMERA : null, cloak);
            cloak.addVideo(p);
            // Only to know its copies again; the video notices by itself when nobody wants it any more.
            trackGroup(p.track, () => undefined);
            return p.track;
          }
          const m = new MicPipeline(track, constraints, how.virtual ? MIC : null, (x) => cloak.removeMic(x));
          cloak.addMic(m);
          return m.track;
        } catch (e) {
          // Fail open: Meet gets the hardware track.
          console.warn('[cloak] could not wrap', track.kind, e);
          cloak.toast(`Cloak could not start: ${String(e)}`, 'warn');
          return track;
        }
      });
      void refreshDevices();
      return new MediaStream(tracks);
    }

    async function refreshDevices(): Promise<MediaDeviceInfo[]> {
      const list = await Reflect.apply(realList, navigator.mediaDevices, []);
      const pick = (kind: MediaDeviceKind) =>
        list
          .filter((d) => d.kind === kind && d.deviceId && d.label)
          .map((d) => ({ id: d.deviceId, label: d.label }));
      cloak.cameras = pick('videoinput');
      cloak.mics = pick('audioinput');
      return list;
    }

    async function listDevices(): Promise<MediaDeviceInfo[]> {
      const list = await refreshDevices();
      await settled();
      if (cloak.settings.cameraMode !== 'virtual') return list;
      const of = (kind: MediaDeviceKind): MediaDeviceInfo[] => list.filter((d) => d.kind === kind);
      const cameras = of('videoinput');
      const mics = of('audioinput');
      return [
        ...list,
        ...(cameras.length
          ? [
              virtualDevice(
                'videoinput',
                CAMERA,
                cameras.some((d) => d.label),
              ),
            ]
          : []),
        ...(mics.length
          ? [
              virtualDevice(
                'audioinput',
                MIC,
                mics.some((d) => d.label),
              ),
            ]
          : []),
      ];
    }

    /** While others see this screen, or are about to, Cloak draws nothing on the page. */
    async function shareScreen(asked: Promise<MediaStream>): Promise<MediaStream> {
      const done = cloak.shareStarted();
      try {
        const stream = await asked;
        const [track] = stream.getVideoTracks();
        if (track) {
          // Chrome's own "Stop sharing" ends the track; Meet's button stops every copy of it.
          track.addEventListener('ended', done);
          trackGroup(track, done);
        } else done();
        return stream;
      } catch (e) {
        done();
        throw e;
      }
    }

    // Proxies of the native functions keep `toString()`, `name` and `length` native.
    proto.getUserMedia = new Proxy(realGet, {
      apply: (_target, self: MediaDevices, [c]: [MediaStreamConstraints?]) => getMedia(self, c ?? {}),
    });
    proto.enumerateDevices = new Proxy(realList, { apply: () => listDevices() });
    proto.getDisplayMedia = new Proxy(proto.getDisplayMedia, {
      apply: (target, self: MediaDevices, args: [DisplayMediaStreamOptions?]) =>
        shareScreen(Reflect.apply(target, self, args)),
    });
  },
});
