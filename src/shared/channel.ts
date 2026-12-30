/**
 * Private channel between the MAIN-world hook and the ISOLATED bridge. The port changes hands in a
 * synchronous DOM event at document_start, before any page script exists that could listen. After
 * that the page cannot read or forge messages, which a nonce over window.postMessage could not
 * guarantee, since every window message is visible to the page.
 */
const HELLO = 'cloak:hello';
const PORT = 'cloak:port';

type Side = 'hook' | 'bridge';

/** Returns a sender. Messages sent before the other side connects are queued. */
export function pageChannel<In>(
  side: Side,
  onMessage: (m: In, port: MessagePort | undefined) => void,
): (m: unknown, transfer?: Transferable[]) => void {
  let port: MessagePort | null = null;
  const queue: [unknown, Transferable[]][] = [];
  const adopt = (p: MessagePort): void => {
    port = p;
    p.onmessage = (e: MessageEvent<In>) => onMessage(e.data, e.ports[0]);
    for (const [m, t] of queue.splice(0)) p.postMessage(m, t);
  };

  if (side === 'hook') {
    const offer = (): void => {
      if (port) return;
      const { port1, port2 } = new MessageChannel();
      // The bridge answers synchronously by calling preventDefault().
      const taken = !document.dispatchEvent(new MessageEvent(PORT, { ports: [port2], cancelable: true }));
      if (taken) adopt(port1);
    };
    document.addEventListener(HELLO, offer);
    offer();
  } else {
    document.addEventListener(PORT, (e) => {
      const p = (e as MessageEvent).ports[0];
      if (port || !p) return;
      e.preventDefault();
      adopt(p);
    });
    document.dispatchEvent(new Event(HELLO));
  }

  return (m, transfer = []) => {
    if (port) port.postMessage(m, transfer);
    else queue.push([m, transfer]);
  };
}
