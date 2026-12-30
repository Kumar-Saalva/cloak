import type { MlClient } from '../../ml/client';
import type { Portrait } from './portrait';
import type { RemixAnswer, RemixAsk } from './session';

/** What the effect tells the rest of Cloak. */
export interface News {
  /** The cells set out for a picture. */
  flying?: boolean;
  /** Their brightness is evened out, because the user's clothes are all dark or all bright. */
  helping?: boolean;
}
/** The way from an effect on Meet's page to Cloak's own frame, where workers and files are. */
let ml: MlClient | null = null;
let hear: ((news: News) => void) | null = null;
/** Called once, by the controller. */
export const linkRemix = (client: MlClient, listener: (news: News) => void = () => undefined): void =>
  void ([ml, hear] = [client, listener]);
export const tell = (news: News): void => hear?.(news);

export const canRemix = (): boolean => ml?.ready === true;
const asked = <T>(send: (client: MlClient) => Promise<T>): Promise<T> =>
  ml ? send(ml) : Promise.reject(new Error('no connection for Pixel Remix'));

export const askSolver = (ask: RemixAsk): Promise<RemixAnswer> =>
  asked((c) => c.request('remix', { ask }, [ask.cells.buffer], 5000));
/** This effect is over. The last one takes the worker with it. */
export const leaveSolver = (key: number): void =>
  void asked((c) => c.request('remixEnd', { key }, [], 5000)).catch(() => undefined);
/** The first time two models have to load. */
export const askPortrait = (picture: string): Promise<Portrait> =>
  asked((c) => c.request('remixPicture', { picture }, [], 40_000));
