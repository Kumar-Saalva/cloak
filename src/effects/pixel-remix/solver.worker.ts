import { serve } from '../../ml/worker-rpc';
import { RemixSession, type RemixAnswer, type RemixAsk } from './session';

/** Meet can use two cameras at once, such as for a preview. */
const MOST = 4;
const sessions = new Map<number, RemixSession>();
function sessionOf(key: number): RemixSession {
  let known = sessions.get(key);
  if (!known) {
    if (sessions.size >= MOST) sessions.delete([...sessions.keys()][0]!);
    sessions.set(key, (known = new RemixSession()));
  }
  return known;
}
serve<RemixAsk & { id: number }, RemixAnswer>(
  Promise.resolve((ask) => sessionOf(ask.key).next(ask)),
  (r) => [r.from.buffer],
);
