import type { Command, RuntimeMessage, Status } from './types';

/** Meet tabs, most recently used first. Host access to Meet is enough; no "tabs" permission needed. */
async function meetTabs(): Promise<number[]> {
  const tabs = await chrome.tabs.query({ url: 'https://meet.google.com/*' });
  return tabs
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    .flatMap((t) => (t.id === undefined ? [] : [t.id]));
}

const ask = (tab: number, m: RuntimeMessage): Promise<unknown> =>
  // Tabs opened before the extension was installed have no listener.
  chrome.tabs.sendMessage(tab, m).catch(() => null);

/** The tab to control: the latest one using a Cloak device, or else the latest one with Cloak in it. */
export async function currentMeet(): Promise<{ tab: number; status: Status } | null> {
  const found = await Promise.all(
    (await meetTabs()).map(async (tab) => ({
      tab,
      status: (await ask(tab, { type: 'getStatus' })) as Status | null,
    })),
  );
  const ready = found.filter((f): f is { tab: number; status: Status } => f.status !== null);
  return ready.find((f) => f.status.cameraActive || f.status.micActive) ?? ready[0] ?? null;
}

export async function sendCommand(command: Command): Promise<boolean> {
  const meet = await currentMeet();
  if (meet) await ask(meet.tab, { type: 'command', command });
  return meet !== null;
}
