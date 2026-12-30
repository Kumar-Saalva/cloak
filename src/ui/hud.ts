import type { MaskImage } from '../shared/ml-protocol';
import type { Hud } from '../shared/types';

const CSS = `
:host { all: initial; }
div { position: fixed; z-index: 2147483645; left: 16px; bottom: 90px; width: 336px; padding: 10px; border-radius: 10px;
  background: #0b0d11e6; color: #d7dbe3; font: 12px/1.5 ui-monospace, monospace; pointer-events: none; }
pre { margin: 0 0 8px; font: inherit; white-space: pre-wrap; }
figure { display: inline-block; margin: 0 4px 0 0; } canvas { display: block; width: 152px; border-radius: 4px; }
`;

/** Debug overlay on the Meet page: speeds, the person mask, and the room as Cloak knows it. */
export class HudView {
  private readonly host = document.createElement('cloak-hud');
  private readonly text = document.createElement('pre');
  private readonly mask = document.createElement('canvas');
  private readonly room = document.createElement('canvas');

  constructor() {
    const root = this.host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    const box = document.createElement('div');
    box.append(this.text, this.figure('Person', this.mask), this.figure('Room', this.room));
    root.append(style, box);
  }

  private figure(label: string, canvas: HTMLCanvasElement): HTMLElement {
    const f = document.createElement('figure');
    f.append(label, canvas);
    return f;
  }

  show(on: boolean): void {
    if (!on) this.host.remove();
  }

  update(hud: Hud): void {
    if (!this.host.isConnected) document.documentElement.append(this.host);
    this.text.textContent = hud.lines.join('\n');
    this.paint(this.mask, hud.mask);
    this.paint(this.room, hud.room);
  }

  private paint(canvas: HTMLCanvasElement, m: MaskImage | null): void {
    canvas.width = m?.width ?? 160;
    canvas.height = m?.height ?? 90;
    const g = canvas.getContext('2d');
    if (!g || !m) return;
    const image = g.createImageData(m.width, m.height);
    const channels = m.data.length / (m.width * m.height);
    for (let i = 0; i < m.width * m.height; i++) {
      for (let c = 0; c < 3; c++) image.data[i * 4 + c] = m.data[channels === 4 ? i * 4 + c : i] ?? 0;
      // Unknown parts of the room look dim.
      image.data[i * 4 + 3] = channels === 4 ? 90 + (m.data[i * 4 + 3] ?? 0) * 0.65 : 255;
    }
    g.putImageData(image, 0, 0);
  }
}
