import {
  Box3,
  DirectionalLight,
  Group,
  HemisphereLight,
  Matrix4,
  type Mesh,
  type Object3D,
  PerspectiveCamera,
  Quaternion,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from '@pixiv/three-vrm';
import { UserProblem } from './worker-rpc';
import { loadImage } from '../shared/library';
import type { AvatarPicture, AvatarPose, Limb, Point3 } from '../shared/ml-protocol';

type Job = AvatarPose & { id: number };

const FOV = 28;
/** One unit is the height of the picture, at this distance from the camera. */
const DISTANCE = 0.5 / Math.tan(((FOV / 2) * Math.PI) / 180);
/** From the T of the file to arms that hang down. */
const ARM = 1.22;

interface Puppet {
  vrm: VRM;
  root: Group;
  /** In the file's own units: the middle of the head above the feet, and the height of the head. */
  middle: number;
  head: number;
  /** Models of the older format look the other way. */
  flip: boolean;
  arms: [Arm, Arm];
}

const DOWN = new Vector3(0, -1, 0);
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'] as const;
const JOINTS = ['Proximal', 'Intermediate', 'Distal'] as const;
const THUMB = ['Metacarpal', 'Proximal', 'Distal'] as const;
/** A wrist bends no further than this. */
const WRIST = 1.2;

/** The rotation that turns one pair of directions, at right angles, into another. */
function between(a: Vector3, b: Vector3, a2: Vector3, b2: Vector3): Quaternion {
  const basis = (x: Vector3, y: Vector3): Matrix4 => {
    const side = y.clone().addScaledVector(x, -y.dot(x)).normalize();
    return new Matrix4().makeBasis(x, side, new Vector3().crossVectors(x, side));
  };
  return new Quaternion().setFromRotationMatrix(basis(a2, b2).multiply(basis(a, b).transpose()));
}

interface Skull {
  at: Vector3;
  size: Vector3;
}

/** One arm of an avatar. Files differ in where its bones point at rest. */
class Arm {
  private readonly nodes: Record<string, Object3D | null> = {};
  private readonly now: Record<string, Quaternion> = {};
  private readonly rest: { upper: Vector3; lower: Vector3; hand: Vector3 };
  private readonly shoulder: Vector3;
  private readonly long: { upper: number; lower: number; hand: number };

  constructor(
    vrm: VRM,
    private readonly side: 'left' | 'right',
    /** 1 when the arm points to +x in the file, -1 for the other. */
    private readonly out: number,
    private readonly front: number,
    private readonly skull: Skull,
  ) {
    const names = [
      'UpperArm',
      'LowerArm',
      'Hand',
      ...FINGERS.flatMap((f) => (f === 'Thumb' ? THUMB : JOINTS).map((j) => f + j)),
    ];
    for (const n of names) this.nodes[n] = vrm.humanoid.getNormalizedBoneNode((side + n) as VRMHumanBoneName);
    const along = (n: string): Vector3 => {
      const at = this.nodes[n]?.position;
      return at && at.length() > 1e-4 ? at.clone().normalize() : new Vector3(out, 0, 0);
    };
    this.rest = { upper: along('LowerArm'), lower: along('Hand'), hand: along('MiddleProximal') };
    this.shoulder = this.nodes.UpperArm?.getWorldPosition(new Vector3()) ?? new Vector3();
    const length = (n: string): number => this.nodes[n]?.position.length() ?? 0;
    this.long = { upper: length('LowerArm'), lower: length('Hand'), hand: length('Hand') * 0.65 };
  }

  /**
   * Most avatars have a much larger head than people, and short arms. A hand that would end up inside or behind
   * the head moves to the side of it, or in front if that is where the user's hand is. And a hand at the user's
   * face is raised as far on an avatar whose arms start low.
   */
  private clear(limb: Limb, upper: Vector3, lower: Vector3, fingers: Vector3): [Vector3, Vector3] {
    const { skull, shoulder, long, front, out } = this;
    const covered = (p: Vector3): boolean => {
      const x = Math.abs(p.x - skull.at.x) / skull.size.x;
      const y = Math.abs(p.y - skull.at.y) / skull.size.y;
      const z = ((p.z - skull.at.z) * front) / skull.size.z;
      // Heads are rather square when seen from the front.
      return x ** 4 + y ** 4 < 2 && z < 1.1;
    };
    const away = limb.beside ? new Vector3(out, 0, front * 0.5) : new Vector3(0, 0, front);
    const chin = skull.at.y - skull.size.y;
    const push = new Vector3();
    for (let step = 0; ; step++) {
      const u = upper.clone().addScaledVector(push, 0.9).normalize();
      const l = lower.clone().add(push).normalize();
      const elbow = shoulder.clone().addScaledVector(u, long.upper);
      const wrist = elbow.clone().addScaledVector(l, long.lower);
      const tip = wrist.clone().addScaledVector(fingers, long.hand);
      const hidden = covered(wrist) || covered(tip);
      const low = limb.high && (wrist.y + tip.y) / 2 < chin;
      // An arm that reaches across passes in front of the chest.
      const side = (p: Vector3): number => ((p.x - skull.at.x) * out) / Math.abs(shoulder.x - skull.at.x);
      const inside = limb.across && side(elbow) < 0.8 && (elbow.z - shoulder.z) * front < skull.size.z * 0.8;
      if (step === 30 || (!hidden && !low && !inside)) return [u, l];
      if (inside) push.z += front * 0.1;
      // Up first, and a little inwards, so that long arms stay in the picture. Then out of the head's way.
      if (low) push.add(new Vector3(-out * 0.05, 0.1, 0));
      else if (hidden) push.addScaledVector(away, 0.1);
    }
  }

  private turn(name: string, to: Quaternion, k: number): void {
    const now = (this.now[name] ??= to.clone());
    this.nodes[name]?.quaternion.copy(now.slerp(to, k));
  }

  /** Hangs down. */
  hang(breath: number, k: number): void {
    const a = ARM + breath;
    const way = new Vector3(this.out * Math.cos(a), -Math.sin(a), 0);
    const upper = new Quaternion().setFromUnitVectors(this.rest.upper, way);
    this.turn('UpperArm', upper, k);
    const lower = new Vector3(this.out * Math.cos(a + 0.12), -Math.sin(a + 0.12), 0).applyQuaternion(
      upper.invert(),
    );
    this.turn('LowerArm', new Quaternion().setFromUnitVectors(this.rest.lower, lower), k);
    this.turn('Hand', new Quaternion(), k);
    for (const f of FINGERS)
      for (const j of f === 'Thumb' ? THUMB : JOINTS) this.turn(f + j, new Quaternion(), k);
  }

  /** Points where the user's arm does. The elbow always bends like an elbow. */
  follow(limb: Limb, body: Quaternion, k: number): void {
    const { rest, front, out } = this;
    const to = ([x, y, z]: Point3): Vector3 =>
      new Vector3(front * x, y, front * z).applyQuaternion(body).normalize();
    const [upper, lower] = this.clear(limb, to(limb.upper), to(limb.lower), to(limb.hand.fingers));
    const hinge = new Vector3().crossVectors(rest.upper, new Vector3(0, 0, front)).normalize();
    const wanted = new Vector3().crossVectors(upper, lower);
    // Of a straight arm the elbow says nothing, so it counts little there.
    wanted.addScaledVector(
      hinge.clone().applyQuaternion(new Quaternion().setFromUnitVectors(rest.upper, upper)),
      0.15,
    );
    const q1 = between(rest.upper, hinge, upper, wanted);
    const q2 = new Quaternion().setFromUnitVectors(
      rest.lower,
      lower.clone().applyQuaternion(q1.clone().invert()),
    );
    // The hand, seen from the lower arm. Turning it round is shared with the arm, as the bones there do.
    const hand = between(rest.hand, DOWN, to(limb.hand.fingers), to(limb.hand.palm));
    const inside = q1.clone().multiply(q2).invert().multiply(hand);
    if (inside.w < 0) inside.set(-inside.x, -inside.y, -inside.z, -inside.w);
    const spin = inside.x * rest.lower.x + inside.y * rest.lower.y + inside.z * rest.lower.z;
    const twist = new Quaternion(
      rest.lower.x * spin,
      rest.lower.y * spin,
      rest.lower.z * spin,
      inside.w,
    ).normalize();
    const share = new Quaternion().slerp(twist, 0.6);
    q2.multiply(share);
    inside.premultiply(share.clone().invert());
    const angle = 2 * Math.acos(Math.min(1, Math.abs(inside.w)));
    if (angle > WRIST) inside.copy(new Quaternion().slerp(inside, WRIST / angle));
    this.turn('UpperArm', q1, k);
    this.turn('LowerArm', q2, k);
    this.turn('Hand', inside, k);
    const curl = new Vector3().crossVectors(rest.hand, DOWN).normalize();
    limb.hand.curls.forEach((bend, i) => {
      const [f, j] = [Math.floor(i / 3), i % 3];
      if (f)
        this.turn(FINGERS[f]! + JOINTS[j]!, new Quaternion().setFromAxisAngle(curl, Math.min(1.7, bend)), k);
      else if (j)
        this.turn(
          'Thumb' + THUMB[j]!,
          new Quaternion().setFromAxisAngle(new Vector3(0, out * front, 0), Math.min(1, bend)),
          k,
        );
    });
  }
}

/** The room that the head takes, from all corners above the neck. Tips of ears and hats do not count. */
function measure(vrm: VRM, neck: number, top: number): Skull {
  const [xs, ys, zs]: [number[], number[], number[]] = [[], [], []];
  const p = new Vector3();
  vrm.scene.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    const { count } = mesh.geometry.getAttribute('position');
    for (let i = 0; i < count; i++) {
      mesh.localToWorld(mesh.getVertexPosition(i, p));
      if (p.y > neck + (top - neck) * 0.1) {
        xs.push(p.x);
        ys.push(p.y);
        zs.push(p.z);
      }
    }
  });
  const span = (v: number[]): [middle: number, half: number] => {
    v.sort((a, b) => a - b);
    const [low, high] = [v[Math.floor(v.length * 0.04)] ?? 0, v[Math.floor(v.length * 0.96)] ?? 0];
    return [(low + high) / 2, Math.max(0.03, (high - low) / 2)];
  };
  const [x, y, z] = [span(xs), span(ys), span(zs)];
  return { at: new Vector3(x[0], y[0], z[0]), size: new Vector3(x[1], y[1], z[1]) };
}

async function load(name: string): Promise<Puppet> {
  const bundled = /^[a-z]+$/.test(name);
  const file = bundled ? await (await fetch(`/avatars/${name}.vrm`)).blob() : await loadImage(name);
  if (!file) throw new UserProblem('Choose your avatar file again in the Cloak panel');
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(await file.arrayBuffer(), '').catch(() => null);
  const vrm = gltf?.userData.vrm as VRM | undefined;
  if (!vrm?.humanoid.getNormalizedBoneNode('head')) throw new UserProblem('That file is not a VRM avatar');
  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  VRMUtils.combineSkeletons(vrm.scene);
  VRMUtils.rotateVRM0(vrm);
  // Its bones move far from where the file has them, which would make three.js skip whole parts.
  vrm.scene.traverse((o) => (o.frustumCulled = false));
  const flip = vrm.meta.metaVersion === '0';
  const root = new Group().add(vrm.scene);
  root.updateMatrixWorld(true);
  const neck = vrm.humanoid.getNormalizedBoneNode('head')!.getWorldPosition(new Vector3()).y;
  const top = new Box3().setFromObject(vrm.scene, true).max.y;
  const front = flip ? -1 : 1;
  const skull = measure(vrm, neck, top);
  const arms: Puppet['arms'] = [
    new Arm(vrm, 'left', front, front, skull),
    new Arm(vrm, 'right', -front, front, skull),
  ];
  return { vrm, root, middle: (neck + top) / 2, head: Math.max(0.05, top - neck), flip, arms };
}

/** Draws an avatar in a pose. */
export function createPuppets(): (job: Job) => Promise<AvatarPicture> {
  const canvas = new OffscreenCanvas(2, 2);
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setClearColor(0, 0);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const camera = new PerspectiveCamera(FOV, 16 / 9, 0.1, 20);
  const scene = new Scene();
  const key = new DirectionalLight(0xffffff, 1.9);
  key.position.set(-1, 1.4, 2);
  scene.add(key, new HemisphereLight(0xffffff, 0x8890a0, 1.5));

  const loaded = new Map<string, Promise<Puppet>>();
  let current: Puppet | null = null;
  const pack = gl.createBuffer();
  let packed = 0;
  let clock = 0;
  const turn = new Quaternion();
  const none = new Quaternion();
  const smooth = { jaw: 0, blinkLeft: 0, blinkRight: 0, smile: 0, brow: 0, ou: 0, oh: 0 };

  const puppet = async (name: string): Promise<Puppet> => {
    let found = loaded.get(name);
    if (!found) {
      loaded.clear();
      loaded.set(name, (found = load(name)));
      // A file that failed may be replaced.
      found.catch(() => loaded.delete(name));
    }
    return found;
  };

  function move({ vrm, root, middle, head, flip, arms }: Puppet, job: Job): void {
    const { dt, at, axes, expressions: e, away } = job;
    clock += dt;
    // The avatar's own axes: y up and z towards the camera.
    const [right, up, front] = axes.map(([x, y, z]) => new Vector3(x, -y!, -z!)) as [
      Vector3,
      Vector3,
      Vector3,
    ];
    const wanted = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, front));
    if (away) wanted.copy(none);
    turn.slerp(wanted, Math.min(1, dt * 22));
    const local = (k: number): Quaternion => {
      const q = none.clone().slerp(turn, k);
      return flip ? q.set(-q.x, q.y, -q.z, q.w) : q;
    };
    const bone = (name: VRMHumanBoneName): { quaternion: Quaternion } | null =>
      vrm.humanoid.getNormalizedBoneNode(name);
    // Shoulders follow a turning head a little, and the neck takes its share.
    bone('spine')?.quaternion.copy(local(0.1));
    bone('neck')?.quaternion.copy(local(0.35));
    bone('head')?.quaternion.copy(local(0.55));
    const breath = Math.sin(clock * 1.7) * 0.018;
    const body = local(0.1).invert();
    arms.forEach((arm, i) => {
      const limb = away ? null : (job.arms?.[i] ?? null);
      // Quick enough for a wave, slow enough to hide the jumps of the recogniser.
      if (limb) arm.follow(limb, body, Math.min(1, dt * 16));
      else arm.hang(breath, Math.min(1, dt * 7));
    });

    const ease = (name: keyof typeof smooth, to: number, speed: number): number =>
      (smooth[name] += ((away ? 0 : to) - smooth[name]) * Math.min(1, dt * speed));
    const { expressionManager: face } = vrm;
    if (face) {
      const round = Math.min(1, e.pucker * 1.2) * (1 - e.jaw * 0.5);
      face.setValue('aa', ease('jaw', e.jaw, 26) * (1 - round * 0.6));
      face.setValue('ou', ease('ou', round, 18));
      face.setValue('oh', ease('oh', Math.min(1, e.funnel * 1.4) * 0.8, 18));
      face.setValue('happy', ease('smile', e.smile, 12) * 0.85);
      face.setValue('surprised', ease('brow', e.brow, 14) * 0.8);
      const [l, r] = [
        away ? 1 : ease('blinkLeft', e.blinkLeft, 40),
        away ? 1 : ease('blinkRight', e.blinkRight, 40),
      ];
      // Not every file can close one eye.
      const both = !face.getExpression('blinkLeft') || !face.getExpression('blinkRight');
      face.setValue('blink', both ? Math.min(l, r) : 0);
      if (!both) {
        face.setValue('blinkLeft', l);
        face.setValue('blinkRight', r);
      }
    }
    const scale = job.head / head;
    root.scale.setScalar(scale);
    root.position.set(at[0] - job.width / job.height / 2, 0.5 - at[1] - middle * scale, -DISTANCE);
    vrm.update(Math.min(0.05, dt));
  }

  /** Waits for the graphics chip without holding it up. */
  async function read(w: number, h: number): Promise<Uint8Array<ArrayBuffer>> {
    const size = w * h * 4;
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    if (packed !== size) gl.bufferData(gl.PIXEL_PACK_BUFFER, (packed = size), gl.STREAM_READ);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (fence) {
      while (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED)
        await new Promise((r) => setTimeout(r, 2));
      gl.deleteSync(fence);
    }
    if (gl.isContextLost()) throw new Error('The graphics chip was reset');
    const rgba = new Uint8Array(size);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, rgba);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return rgba;
  }

  return async (job) => {
    const next = await puppet(job.avatar);
    if (next !== current) {
      if (current) {
        scene.remove(current.root);
        VRMUtils.deepDispose(current.vrm.scene);
      }
      current = next;
      scene.add(next.root);
    }
    const { width, height } = job;
    if (canvas.width !== width || canvas.height !== height) {
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
    move(next, job);
    renderer.render(scene, camera);
    return { width, height, rgba: await read(width, height) };
  };
}
