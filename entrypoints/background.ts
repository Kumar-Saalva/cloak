import { sendCommand } from '../src/shared/tabs';
import { retire, writeSettings } from '../src/state/settings';
import type { Command, RuntimeMessage } from '../src/shared/types';

/** Replaced at build time. */
declare const __E2E__: boolean;

const HOTKEYS: Record<string, Command> = {
  toggle: { type: 'intent', intent: 'toggle', source: 'hotkey' },
  capture: { type: 'intent', intent: 'capture', source: 'hotkey' },
  normal: { type: 'intent', intent: 'normal', source: 'hotkey' },
  'push-to-talk': { type: 'ptt', down: true },
};

/**
 * The panel in a window of its own, for when Chrome does not show its side panel. An open one is brought
 * to the front instead of adding another.
 */
async function openPanel(): Promise<void> {
  const url = chrome.runtime.getURL('/sidepanel.html');
  const [open] = await chrome.runtime.getContexts({
    contextTypes: ['TAB'],
    documentUrls: [url],
  });
  if (open && open.windowId >= 0) await chrome.windows.update(open.windowId, { focused: true });
  else await chrome.windows.create({ url, type: 'popup', width: 420, height: 860 });
}

export default defineBackground(() => {
  chrome.commands.onCommand.addListener((name) => {
    const command = HOTKEYS[name];
    if (command) void sendCommand(command);
  });
  chrome.runtime.onMessage.addListener((m: RuntimeMessage, _sender, reply) => {
    if (m.type === 'openPanel') void openPanel();
    if (m.type !== 'save') return false;
    void writeSettings(m.patch).finally(() => reply(null));
    // The answer comes later.
    return true;
  });
  chrome.runtime.onInstalled.addListener(({ reason }) => {
    // The first steps are for new users only. The tests open the panel when they need it.
    if (reason === 'install' && !__E2E__) void openPanel();
    if (reason === 'update') {
      void chrome.storage.local.get('settings').then(({ settings }) => {
        if (settings && (settings as { onboarded?: boolean }).onboarded === undefined)
          return writeSettings({ onboarded: true });
      });
      void retire();
    }
  });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});
