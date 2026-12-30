# Cloak

**Turn invisible in Google Meet.** Say "vanish", and you fade out of your own video while your room stays. Say "return",
and you are back.

Cloak is a Chrome extension that edits your own camera and microphone before Meet gets them. Everybody in the call sees
the result, and nobody else has to install anything. All of it runs on your computer: no servers, no account, no
tracking.

![Cloak's effects on a drawn test person: vanishing, scenes, filters and hats](docs/effects.webp)

## What it does

- **Vanish** by voice, hand sign, finger snap or key. Or be a ghost, a floating head, or hide behind a magic cloth
- **Scenes and weather:** beach, city at night, under water, rain, snow, fog, or your own picture
- **Effects:** glasses, hats, fire breath, laser eyes, hologram, cartoon, clones, air drawing and many more
- **Avatars:** twenty characters that copy your face and arms, or your own `.vrm` file
- **Air Strings:** pull strings out of the air with your hands and play them
- **Pixel Remix:** your own pixels fly apart and form a picture
- **Meme Mode:** say your phrase, and your emoji or picture pops up on your video
- **Voice changer, soundboard and captions**

## Install

You need Google Chrome 139 or newer on a computer.

1. Download `cloak-0.1.0-chrome.zip` from [Releases](https://github.com/Kumar-Saalva/cloak/releases/latest).
2. Unzip it to a folder that you will keep. Chrome loads Cloak from there each time.
3. Open `chrome://extensions` and switch on **Developer mode** at the top right.
4. Press **Load unpacked** and choose the folder that has `manifest.json` in it.
5. Refresh Google Meet if it was open. Cloak opens a page with the first steps.

**To update,** unzip the new version over the same folder and press the round arrow on Cloak at `chrome://extensions`.
Your settings stay.

## First call

1. In Meet, open Settings › Video and choose **Cloak Camera**. Under Audio, choose **Cloak Mic**.
2. Wait about 10 seconds until the Cloak bar stops saying "Loading".
3. Press **Capture room** and step out of the picture until the photo is saved.
4. Press **Alt+X**, or hold **Alt+V** and say "vanish".

| Key          | What it does           |
| ------------ | ---------------------- |
| Alt+X        | Vanish or return       |
| Alt+C        | Capture the empty room |
| Alt+V (hold) | Speak a command        |
| Alt+N        | Everything off         |
| Alt+Shift+M  | Meme Mode on or off    |

The first Alt+V downloads Chrome's speech pack. Click the Cloak icon for the panel with everything else, where a round
**i** explains each feature step by step. The [guide](docs/guide.md) has all commands, and help when something does not
work.

## Your own memes and pictures

Cloak comes without memes. Add yours in the panel under **Memes › Add a meme**: a phrase, and an emoji or a picture. For
Pixel Remix, add pictures in its settings. They stay in your Chrome. You can export your memes as a pack for a friend.

Only use pictures of people who are fine with it.

## Privacy and safety

- **Your video, voice and room photo are never uploaded.** The only place your edited video and sound go is your call.
- **Cloak's own pages cannot connect to the internet.** Chrome enforces this through the extension's security policy.
- **It works on `meet.google.com` only,** and asks for no other site.
- **Your data stays in your Chrome profile.** Nobody else gets it with the download. **More › Privacy › Delete all my
  data** removes it.
- **Others in the call are never recorded.**
- **It does not fake attendance.** When you leave while your avatar is on, it says "Away".

If Cloak fails or gets too slow, it sends your normal video, so that your call goes on. **Do not rely on it to hide
something sensitive.** Details are in the [privacy policy](PRIVACY.md).

Found a security problem? Please [report it privately](https://github.com/Kumar-Saalva/cloak/security/advisories/new). For
anything else, open an [issue](https://github.com/Kumar-Saalva/cloak/issues), and leave out private screenshots:
issues are public.

## Build it yourself

You need Node 22 or newer and pnpm 10.

```
pnpm install
pnpm assets     # downloads the models once
pnpm build      # writes .output/chrome-mv3
```

Load `.output/chrome-mv3` as in step 4 above. `pnpm dev` rebuilds as you edit.

| Command                               | What it checks                                                   |
| ------------------------------------- | ---------------------------------------------------------------- |
| `pnpm typecheck` · `pnpm lint`        | Types and style                                                  |
| `pnpm test`                           | The logic, in seconds                                            |
| `pnpm fixtures`, then `pnpm test:e2e` | The extension in a real browser. Needs ffmpeg                    |
| `pnpm test:pictures`                  | Every effect against its saved picture                           |
| `pnpm test:clean`                     | The zipped extension in a new profile, and that it sends nothing |

Built with TypeScript, Svelte, WXT, WebGL and MediaPipe. [How it works](docs/guide.md#how-it-works) ·
[Writing an effect](docs/effects.md) · [Demo script](docs/demo.md)

## Credits

Models, avatars, fonts and libraries are by others and keep their own licences: see [LICENSES.md](LICENSES.md). The finger
snap model was fitted on some clips for non-commercial use only, so Cloak is free and must not be sold as it is.

Cloak is not made by, or connected with, Google. Google Meet is a trademark of Google LLC.
