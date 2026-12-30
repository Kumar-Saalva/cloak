import { WorkerClient } from '../../ml/worker-rpc';
import type { RemixAnswer, RemixAsk } from './session';

/** For the extension's own frame: one worker for every camera in use. */
const solvers = new WorkerClient<RemixAsk & { id: number }, RemixAnswer>(
  () => new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' }),
);
const users = new Set<number>();

export function solve(id: number, ask: RemixAsk): Promise<RemixAnswer> {
  users.add(ask.key);
  return solvers.run({ id, ...ask }, [ask.cells.buffer]);
}
export function endSolver(key: number): void {
  users.delete(key);
  if (!users.size) solvers.rest();
}
