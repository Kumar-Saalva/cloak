import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'wxt';

/** Photos of real people: git-ignored, and served by `pnpm dev` only. Release builds never contain them. */
const STICKERS = path.resolve('stickers/custom');

/** The licences of what is bundled ask for their text to come along. */
const LICENCES = {
  'LICENSES.md': 'LICENSES.md',
  'PRIVACY.md': 'PRIVACY.md',
  'mediapipe-LICENSE.txt': 'node_modules/@mediapipe/tasks-vision/LICENSE',
  'mediapipe-NOTICE.txt': 'node_modules/@mediapipe/tasks-vision/NOTICE',
  'three-LICENSE.txt': 'node_modules/three/LICENSE',
  'three-vrm-LICENSE.txt': 'node_modules/@pixiv/three-vrm/LICENSE',
  'svelte-LICENSE.txt': 'node_modules/svelte/LICENSE.md',
};

const key = (k: string) => ({ default: `Alt+${k}` });

export default defineConfig({
  modules: ['@wxt-dev/module-svelte'],
  targetBrowsers: ['chrome'],
  vite: ({ mode }) => ({
    define: { __E2E__: JSON.stringify(mode === 'e2e') },
    worker: { format: 'es' as const },
  }),
  hooks: {
    'build:publicAssets': (wxt, files) => {
      for (const [name, file] of Object.entries(LICENCES))
        files.push({ absoluteSrc: path.resolve(file), relativeDest: `licenses/${name}` });
      if (wxt.config.command !== 'serve' || !existsSync(STICKERS)) return;
      for (const name of readdirSync(STICKERS))
        files.push({ absoluteSrc: path.join(STICKERS, name), relativeDest: `dev-stickers/${name}` });
    },
  },
  manifest: {
    name: 'Cloak',
    description: 'Turn invisible in Google Meet. Everything runs on your computer.',
    minimum_chrome_version: '139',
    permissions: ['storage', 'sidePanel'],
    host_permissions: ['https://meet.google.com/*'],
    action: { default_title: 'Open Cloak' },
    // Chrome allows four suggested shortcuts per extension, and refuses Alt+Shift with X, C or N.
    commands: {
      toggle: { suggested_key: key('X'), description: 'Vanish or return' },
      capture: { suggested_key: key('C'), description: 'Capture the empty room' },
      'push-to-talk': { suggested_key: key('V'), description: 'Hold to speak a command' },
      normal: { suggested_key: key('N'), description: 'Clear all effects' },
    },
    content_security_policy: {
      // Nothing may be loaded from the network or sent to it, whatever a file or a library asks for. This is
      // also what stops MediaPipe's usage logging. "blob:" and "data:" are already in memory: the user's files.
      extension_pages: [
        "default-src 'none'",
        "script-src 'self' 'wasm-unsafe-eval'",
        "worker-src 'self'",
        "connect-src 'self' blob:",
        "img-src 'self' blob: data:",
        "media-src 'self' blob: data:",
        "font-src 'self' blob: data:",
        "style-src 'self' 'unsafe-inline'",
        "object-src 'none'",
        "frame-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
        "frame-ancestors 'self' https://meet.google.com",
      ].join('; '),
    },
    web_accessible_resources: [
      // Only the frame itself: it loads its models and WASM from its own origin.
      { resources: ['ml-frame.html'], matches: ['https://meet.google.com/*'] },
    ],
  },
});
