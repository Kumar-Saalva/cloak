import { inTrackGroup } from '../audio/track-group';

/**
 * Meet shows people their own video mirrored, while everyone else gets it as it is. Text on a card is then
 * backwards for the user alone. Turning the picture the right way round for them, and not the text in what
 * is sent, keeps it readable for both.
 */
export class SelfView {
  private readonly turned = new Set<HTMLVideoElement>();

  /** Call often: Meet makes new elements whenever its layout changes. */
  update(readable: boolean): void {
    if (!readable && !this.turned.size) return;
    const wanted = new Set(readable ? [...document.querySelectorAll('video')].filter(isMirroredSelf) : []);
    for (const v of this.turned)
      if (!wanted.has(v)) {
        v.style.removeProperty('scale');
        this.turned.delete(v);
      }
    for (const v of wanted) {
      if (this.turned.has(v)) continue;
      // Comes on top of Meet's own transform, wherever that is, and leaves it alone.
      v.style.setProperty('scale', '-1 1', 'important');
      this.turned.add(v);
    }
  }
}

function isMirroredSelf(v: HTMLVideoElement): boolean {
  const { srcObject } = v;
  if (!(srcObject instanceof MediaStream) || !srcObject.getVideoTracks().some(inTrackGroup)) return false;
  let mirrored = false;
  for (let e: Element | null = v; e; e = e.parentElement) {
    const { transform } = getComputedStyle(e);
    // scaleX(-1) and rotateY(180deg) both turn the first number negative.
    if (transform !== 'none' && new DOMMatrixReadOnly(transform).m11 < 0) mirrored = !mirrored;
  }
  return mirrored;
}
