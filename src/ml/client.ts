import type { MlRequest, MlResponse, MlResults, Place } from '../shared/ml-protocol';

type Payload<T extends MlRequest['type']> = Omit<Extract<MlRequest, { type: T }>, 'type' | 'id'>;
interface Pending {
  resolve(r: never): void;
  reject(e: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const LOST_MS = 3000;

/** Page-side handle on the ML iframe. Every request has a deadline, so a dead frame cannot hang video. */
export class MlClient {
  ready = false;
  /** Where the hand and body models run on this computer, and whether that was measured. Known once ready. */
  where: { place: Place; tried: boolean } = { place: 'GPU', tried: false };
  /** The frame has not answered for so long that it must have stopped. */
  onLost: () => void = () => undefined;
  private port: MessagePort | null = null;
  private readonly pending = new Map<number, Pending>();
  /** Segment requests that timed out and were never answered, and when that was. */
  private readonly overdue = new Map<number, number>();
  private nextId = 0;

  /** Called for each new iframe, including replacements after a crash. */
  async connect(port: MessagePort): Promise<void> {
    this.disconnect();
    this.port = port;
    port.onmessage = ({ data }: MessageEvent<MlResponse>) => {
      this.overdue.delete(data.id);
      const p = this.pending.get(data.id);
      if (!p) return;
      this.pending.delete(data.id);
      clearTimeout(p.timer);
      if (data.ok) p.resolve(data.result as never);
      else p.reject(new Error(data.error));
    };

    const where = await this.request('warm', {}, [], 60_000);
    if (this.port !== port) return;
    this.where = where;
    this.ready = true;
  }

  disconnect(): void {
    this.ready = false;
    this.port?.close();
    this.port = null;
    this.overdue.clear();
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error('ML frame disconnected'));
    }
    this.pending.clear();
  }

  request<T extends MlRequest['type']>(
    type: T,
    payload: Payload<T>,
    transfer: Transferable[],
    timeoutMs: number,
  ): Promise<MlResults[T]> {
    const { port } = this;
    if (!port) return Promise.reject(new Error('ML frame not connected'));
    // Fail at once while an earlier frame is unanswered: waiting again would stutter every frame.
    if (type === 'segment' && this.overdue.size) {
      const [first = 0] = this.overdue.values();
      if (performance.now() - first > LOST_MS) {
        this.disconnect();
        this.onLost();
      }
      return Promise.reject(new Error('ML frame not responding'));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (type === 'segment') this.overdue.set(id, performance.now());
        reject(new Error(`ML ${type} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      port.postMessage({ type, id, ...payload }, transfer);
    });
  }
}
