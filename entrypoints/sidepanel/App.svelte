<script lang="ts">
  import { onMount } from 'svelte';
  import Backup from './Backup.svelte';
  import Effects from './Effects.svelte';
  import Face from './Face.svelte';
  import Info from './Info.svelte';
  import Keywords from './Keywords.svelte';
  import Memes from './Memes.svelte';
  import Scenes from './Scenes.svelte';
  import SnapLesson from './SnapLesson.svelte';
  import SnapLine from './SnapLine.svelte';
  import Sound from './Sound.svelte';
  import Welcome from './Welcome.svelte';
  import { clearPrepared } from '../../src/effects/pixel-remix/store';
  import { clearPlates } from '../../src/ml/plate-store';
  import { clearLibrary } from '../../src/shared/library';
  import { currentMeet, sendCommand } from '../../src/shared/tabs';
  import type { Command, GestureName, Intent, RuntimeMessage, Settings, Status, VoiceState } from '../../src/shared/types';
  import { allScenes } from '../../src/state/scenes';
  import { MODE_PHRASES } from '../../src/triggers/parser';
  import { tip } from '../../src/ui/keywords';
  import { guideFor } from '../../src/ui/guides';
  import { ENOUGH_KNOWN, MODES, percent } from '../../src/ui/modes';
  import { jobs, SIGNS, TRANSITIONS } from '../../src/ui/params';
  import { DEFAULT_SETTINGS, loadSettings, onSettings, saveSettings } from '../../src/state/settings';

  let settings = $state<Settings>(DEFAULT_SETTINGS);
  let status = $state<Status | null>(null);
  let shortcuts = $state<{ name: string; keys: string }[]>([]);

  /** Saved settings are here; until then nothing may be shown that they decide. */
  let ready = $state(false);

  const TABS = [
    ['vanish', 'Vanish', 'M12 3a5 5 0 0 1 5 5c0 3-2 5-5 5S7 11 7 8a5 5 0 0 1 5-5M4 21c0-3 2-5 4-6m12 6c0-3-2-5-4-6M10 18h4M9 21h6'],
    ['scenes', 'Scenes', 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M16 8.5h.01'],
    ['effects', 'Effects', 'M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 3v4M17 5h4M5 17v4M3 19h4'],
    ['sound', 'Sound', 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3M5 11a7 7 0 0 0 14 0M12 18v3'],
    ['memes', 'Memes', 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18M8 14c1 2 2.500 3 4 3s3-1 4-3zM9 9.500h.01M15 9.500h.01'],
    ['control', 'Control', 'M8 12V5.500a1.500 1.500 0 0 1 3 0V11m0-6.500a1.500 1.500 0 0 1 3 0V11m0-4.500a1.500 1.500 0 0 1 3 0V14c0 4-2 7-6 7-3 0-4-1-7-6-.8-1.500 1-2.500 2-1.500l2 2'],
    ['more', 'More', 'M4 7h9m4 0h3M4 17h3m4 0h9M15 5v4M9 15v4'],
  ] as const;
  type Tab = (typeof TABS)[number][0];
  const KEY = 'cloak-tab';
  let tab = $state<Tab>(TABS.find(([id]) => id === localStorage.getItem(KEY))?.[0] ?? 'vanish');
  const openTab = (id: Tab): void => {
    tab = id;
    localStorage.setItem(KEY, id);
  };
  /** Arrow keys move between tabs, as they do in other programs. */
  const step = (e: KeyboardEvent, i: number): void => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const [id] = TABS[(to + TABS.length) % TABS.length]!;
    openTab(id);
    document.getElementById(`tab-${id}`)?.focus();
  };

  const VOICE: Record<VoiceState, string> = {
    off: 'Off',
    idle: 'Waiting',
    listening: 'Listening',
    'needs-download': 'Language pack needed',
    downloading: 'Downloading language pack…',
    unavailable: 'Not available on this device',
    error: 'Problem',
  };

  const set = <K extends keyof Settings>(key: K, value: Settings[K]): void => {
    settings = { ...settings, [key]: value };
    void saveSettings({ [key]: value });
  };
  const patch = (p: Partial<Settings>): void => {
    settings = { ...settings, ...p };
    // Svelte's own proxies cannot be stored.
    void saveSettings($state.snapshot(p) as Partial<Settings>);
  };
  const signs = Object.entries(SIGNS) as [GestureName, string][];
  const send = async (c: Command): Promise<void> => {
    if (!(await sendCommand(c))) status = null;
  };
  /** Also works without a call: what is stored belongs to the extension, not to Meet. */
  const forgetRoom = async (): Promise<void> => {
    await send({ type: 'forgetRoom' });
    await clearPlates();
    forgotten = 'The room photos are deleted.';
  };
  let sure = $state(false);
  let forgotten = $state('');
  const forgetAll = async (): Promise<void> => {
    if (!sure) return void (sure = true);
    sure = false;
    await send({ type: 'forgetRoom' });
    await clearLibrary();
    await clearPrepared();
    localStorage.clear();
    await chrome.storage.local.clear();
    forgotten = 'Everything is deleted. Refresh your Meet tabs.';
  };
  const intent = (i: Intent): Promise<void> => send({ type: 'intent', intent: i, source: 'ui' });

  const headline = $derived.by(() => {
    if (!status) return ['No Meet tab', 'Open meet.google.com, or refresh it if Cloak was just installed.'];
    if (!status.cameraActive)
      return [
        'Camera not in use',
        settings.cameraMode === 'virtual'
          ? 'In Meet, open Settings › Video and choose “Cloak Camera”.'
          : 'Turn on your camera in Meet.',
      ];
    if (status.still) return ['Recovering', 'Something went wrong. Others see a still picture for up to 3 seconds, not you.'];
    if (status.bypassed) return ['Paused', 'Something went wrong, so others see your normal video.'];
    if (!status.loaded) return ['Loading', 'Others see your normal video for a few more seconds.'];
    if (status.mode !== 'none') return [MODES[status.mode].name, MODES[status.mode].tells];
    if (status.capture === 'waiting') return ['Step out of frame', 'Waiting until the room is empty.'];
    if (status.capture === 'capturing') return ['Capturing', 'Stay out of frame.'];
    if (status.capture === 'none') return ['Capture your room', 'Cloak needs one photo of it without you.'];
    if (status.capture === 'moved') return ['Visible', 'The view changed since the room photo. Capture the room again for the cleanest result.'];
    if (status.capture === 'learning') return ['Visible', 'Learning the room as you move. A room photo gives a cleaner result.'];
    return ['Visible', 'Ready to vanish.'];
  });
  const modes = Object.entries(MODES) as [keyof typeof MODES, { name: string }][];
  /** A colour chosen by hand replaces what a scan learned. */
  const setCloth = (colour: string): void => {
    const cloth = { clothColour: colour, clothTable: '' };
    settings = { ...settings, ...cloth };
    void saveSettings(cloth);
  };
  /** Picks the cloth colour from anywhere on screen, such as the self-view in Meet. */
  const pickColour = async (): Promise<void> => {
    try {
      setCloth((await new EyeDropper().open()).sRGBHex);
    } catch {
      // Cancelled with Escape.
    }
  };
  /** Where the user has been sitting all along, Cloak can only guess. */
  const roomKnown = $derived(
    !status?.cameraActive || status.known === null
      ? ''
      : `Room known: ${percent(status.known)}. ` +
          (status.known >= ENOUGH_KNOWN ? 'You can vanish without a photo.' : 'Move aside to show Cloak the rest.'),
  );
  const canVanish = $derived(status?.cameraActive === true && status.canHide);
  /** Reading the colours of the cloth makes the user visible for a moment, and the mode ends. */
  let scanning = $state(false);
  $effect(() => {
    if (status?.mode === 'chroma') scanning = false;
  });

  onMount(() => {
    void loadSettings().then((s) => {
      settings = s;
      ready = true;
    });
    onSettings((s) => (settings = s));
    const refresh = async (): Promise<void> => {
      status = (await currentMeet())?.status ?? null;
    };
    void refresh();
    const timer = setInterval(() => void refresh(), 1500);
    const listen = (m: RuntimeMessage): void => {
      if (m.type === 'status' && m.status.cameraActive) status = m.status;
    };
    chrome.runtime.onMessage.addListener(listen);
    void chrome.commands.getAll().then((all) => {
      shortcuts = all.flatMap((c) => (c.description ? [{ name: c.description, keys: c.shortcut ?? '' }] : []));
    });
    return () => {
      clearInterval(timer);
      chrome.runtime.onMessage.removeListener(listen);
    };
  });
</script>

{#snippet slider(label: string, key: 'fadeMs' | 'ghostStrength' | 'dilatePx' | 'featherPx' | 'captureDelayS' | 'clothTolerance' | 'snapSensitivity', min: number, max: number, step: number, show: (v: number) => string)}
  <label class="row">
    <span>{label}</span>
    <input type="range" {min} {max} {step} value={settings[key]} onchange={(e) => set(key, e.currentTarget.valueAsNumber)} />
    <output>{show(settings[key])}</output>
  </label>
{/snippet}

{#snippet toggle(label: string, key: 'gestureEnabled' | 'voiceEnabled' | 'progressive' | 'paintWall' | 'lockExposure' | 'snapEnabled' | 'hudEnabled')}
  <label class="row">
    <span>{label}</span>
    <input type="checkbox" role="switch" checked={settings[key]} onchange={(e) => set(key, e.currentTarget.checked)} />
  </label>
{/snippet}

<main>
  <header data-mode={status?.bypassed ? 'warn' : (status?.mode ?? 'none')}>
    <p class="brand">Cloak</p>
    <h1>{headline[0]}</h1>
    <p>{headline[1]}</p>
    {#if status?.cameraActive}<p class="meter">{status.fps} fps · {status.frameMs} ms per frame</p>{/if}
    {#if roomKnown}<p class="meter">{roomKnown}</p>{/if}
    {#if status?.sharing}<p class="meter">Cloak’s bar and messages are hidden in Meet while you share your screen.</p>{/if}
    {#if settings.onboarded || status?.bypassed}
    <div class="actions">
      {#if status?.bypassed}
        <button class="primary" onclick={() => send({ type: 'retry' })}>Try again</button>
      {:else if canVanish}
        <button class="primary" onclick={() => intent('toggle')}>{status?.mode === 'none' ? 'Vanish' : 'Return'}</button>
      {/if}
      <button class:primary={(!canVanish || status?.capture === 'moved') && !status?.bypassed} disabled={!status?.cameraActive} onclick={() => intent('capture')}>
        {status?.capture === 'ready' ? 'Recapture room' : 'Capture room'}
      </button>
      <Info guide="capture" />
    </div>
    {/if}
  </header>

  {#if !ready}
    <p class="hint">Loading…</p>
  {:else if !settings.onboarded}
    {#if forgotten}<p class="hint" role="status">{forgotten}</p>{/if}
    <Welcome {settings} {status} {patch} send={(c) => void send(c)} />
  {:else}
  <div class="tabs" role="tablist" aria-label="Parts of Cloak">
    {#each TABS as [id, name, icon], i (id)}
      <button
        role="tab"
        id="tab-{id}"
        aria-selected={tab === id}
        aria-controls="part-{id}"
        tabindex={tab === id ? 0 : -1}
        onclick={() => openTab(id)}
        onkeydown={(e) => step(e, i)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={icon} /></svg>{name}</button>
    {/each}
  </div>
  <div class="part" role="tabpanel" id="part-{tab}" aria-labelledby="tab-{tab}">
  {#if tab === 'vanish'}
  <section>
    <h2>Modes</h2>
    <div class="modes">
      {#each modes as [mode, { name }] (mode)}
        {@const guide = guideFor(mode)}
        <div class="tile" class:guided={guide}>
          <button
            aria-pressed={status?.mode === mode}
            disabled={!canVanish}
            title={mode === 'full' ? 'Say “Hey Cloak, vanish”, and “Hey Cloak, return” to end it' : tip(MODE_PHRASES[mode]?.[0] ?? mode)}
            onclick={() => intent(status?.mode === mode ? 'return' : mode === 'full' ? 'vanish' : mode)}>{name}</button>
          {#if guide}<Info {guide} />{/if}
        </div>
      {/each}
    </div>
    <label class="row">
      <span>Transition</span>
      <select value={settings.transition} onchange={(e) => set('transition', e.currentTarget.value as Settings['transition'])}>
        {#each TRANSITIONS.slice(0, 5) as [t, name] (t)}<option value={t}>{name}</option>{/each}
      </select>
    </label>
    {#if status?.mode === 'chroma' || (scanning && status?.mode === 'none')}
      <div class="params" role="group" aria-label="Magic cloth">
        <p>Magic cloth</p>
        <button disabled={!canVanish} onclick={() => { scanning = true; void send({ type: 'scanCloth' }); }}>Scan my cloth</button>
        <p class="hint">Press Scan with the cloth out of view and look at the camera. When the countdown says so, hold the cloth flat so that it fills the middle of the picture.</p>
        <label class="row">
          <span>Colour</span>
          <input type="color" value={settings.clothColour} onchange={(e) => setCloth(e.currentTarget.value)} />
          <button onclick={pickColour}>Pick from screen</button>
        </label>
        {@render slider('Colour range', 'clothTolerance', 0.03, 0.16, 0.01, (v) => `${Math.round(v * 100)}`)}
        <p class="hint">Cloth still showing? Raise the range. Other things vanish as well? Lower it. A strong colour that nothing else in view has works best.</p>
      </div>
    {/if}
  </section>
  <section>
    <div class="head"><h2>Room and edges</h2><Info guide="learn" /></div>
    {@render toggle('Learn the room while you move', 'progressive')}
    {@render toggle('AI paints the wall behind you', 'paintWall')}
    <p class="hint">For when there is no room photo. It is a guess of the part that you always cover, and takes some seconds. Looks odd? Switch it off, or take a room photo.</p>
    {@render toggle('Lock camera exposure, if supported', 'lockExposure')}
    {@render slider('Countdown', 'captureDelayS', 3, 10, 1, (v) => `${v} s`)}
    {@render slider('Fade', 'fadeMs', 0, 2000, 100, (v) => `${(v / 1000).toFixed(1)} s`)}
    {@render slider('Ghost strength', 'ghostStrength', 0.5, 0.7, 0.05, (v) => `${Math.round(v * 100)}%`)}
    {@render slider('Edge coverage', 'dilatePx', 0, 24, 1, (v) => `${v} px`)}
    {@render slider('Edge softness', 'featherPx', 0, 16, 1, (v) => `${v} px`)}
    <p class="hint">See an outline of yourself while invisible? Raise edge coverage.</p>
  </section>
  {:else if tab === 'scenes'}
  <Scenes {settings} {status} {patch} intent={(i) => void intent(i)} />
  {:else if tab === 'effects'}
  <Effects {settings} {status} {patch} intent={(i) => void intent(i)} />
  {:else if tab === 'sound'}
  <Sound {settings} {status} {patch} intent={(i) => void intent(i)} send={(c) => void send(c)} />
  {:else if tab === 'memes'}
  <Memes {settings} {status} {patch} send={(c) => void send(c)} />
  {:else if tab === 'control'}
  <section>
    <div class="head"><h2>Voice</h2><Info guide="voice" /></div>
    {@render toggle('Voice commands', 'voiceEnabled')}
    {#if settings.voiceEnabled}
      <p class="state" data-state={status?.voice}>
        {status ? VOICE[status.voice] : 'Open Meet to check'}{status?.voiceDetail ? ` · ${status.voiceDetail}` : ''}
      </p>
      {#if status?.voice === 'needs-download'}
        <button onclick={() => send({ type: 'installVoice' })}>Download language pack</button>
      {/if}
      <label class="row">
        <span>Language</span>
        <select value={settings.voiceLang} onchange={(e) => set('voiceLang', e.currentTarget.value as Settings['voiceLang'])}>
          <option value="en-IN">English (India)</option>
          <option value="en-US">English (US)</option>
          <option value="hi-IN">Hindi (commands in English)</option>
        </select>
      </label>
      <label class="row">
        <span>When to listen</span>
        <select value={settings.voicePrivacy} onchange={(e) => set('voicePrivacy', e.currentTarget.value as Settings['voicePrivacy'])}>
          <option value="ptt">Only while I hold the key</option>
          <option value="open">Always, after “Hey Cloak”</option>
        </select>
      </label>
      <p class="hint">
        {settings.voicePrivacy === 'ptt'
          ? 'Hold the push-to-talk key and say “vanish”. With Cloak Mic selected, others hear silence.'
          : 'Say “Hey Cloak, vanish”. The “hey” matters: without it Cloak misses you more often. Others will hear it unless you are muted.'}
      </p>
      <Keywords {settings} />
    {/if}
  </section>
  <section>
    <div class="head"><h2>Hand signs and snap</h2><Info guide="signs" /></div>
    {@render toggle('Hand signs', 'gestureEnabled')}
    {#if settings.gestureEnabled}
      <details>
        <summary>What each sign does</summary>
        {#each signs as [sign, label] (sign)}
          <label class="row">
            <span>{label}</span>
            <select value={settings.gestures[sign]} onchange={(e) => patch({ gestures: { ...settings.gestures, [sign]: e.currentTarget.value as Intent } })}>
              {#each jobs(allScenes(settings)) as [job, name] (job)}<option value={job}>{name}</option>{/each}
            </select>
          </label>
        {/each}
        <p class="hint">Hold a sign for about a second. Lower your hand before you use it again.</p>
      </details>
    {/if}
    {@render toggle('Finger snap turns you to dust', 'snapEnabled')}
    {#if settings.snapEnabled}
      {@render slider('Snap sensitivity', 'snapSensitivity', 0, 1, 0.1, (v) => `${Math.round(v * 100)}%`)}
      <p class="hint">Snaps missed? Raise it. Other sounds set it off? Lower it. A sharp clap may count too.</p>
      <SnapLesson {settings} {status} {patch} send={(c) => void send(c)} />
      <SnapLine {settings} {patch} />
    {/if}
  </section>
  <Face {settings} {status} {patch} send={(c) => void send(c)} />
  <section>
    <h2>Shortcuts</h2>
    {#each shortcuts as s (s.name)}
      <p class="row"><span>{s.name}</span><kbd>{s.keys || 'Not set'}</kbd></p>
    {/each}
    <p class="row"><span>Debug overlay, while Meet has focus</span><kbd>Alt+H</kbd></p>
    <p class="row"><span>Memes on or off, while Meet has focus</span><kbd>Alt+Shift+M</kbd></p>
    <button onclick={() => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })}>Change shortcuts</button>
  </section>
  {:else}
  <section>
    <div class="head"><h2>Camera and mic</h2><Info guide="camera" /></div>
    <label class="row">
      <span>Works with</span>
      <select value={settings.cameraMode} onchange={(e) => set('cameraMode', e.currentTarget.value as Settings['cameraMode'])}>
        <option value="virtual">“Cloak Camera” only</option>
        <option value="transparent">Every camera and mic</option>
      </select>
    </label>
    {#if settings.cameraMode === 'virtual'}
      {#each [['Real camera', 'cameraId', status?.cameras], ['Real mic', 'micId', status?.mics]] as const as [label, key, devices] (key)}
        <label class="row">
          <span>{label}</span>
          <select value={settings[key] ?? ''} onchange={(e) => set(key, e.currentTarget.value || null)}>
            <option value="">Automatic</option>
            {#each devices ?? [] as d (d.id)}<option value={d.id}>{d.label}</option>{/each}
          </select>
        </label>
      {/each}
      <p class="hint">Choose “Cloak Camera” and “Cloak Mic” in Meet’s settings. A new device here applies when you turn the camera or mic off and on in Meet.</p>
    {/if}
  </section>
  <section>
    <h2>Performance</h2>
    <p>{status?.cameraActive ? `${status.fps} pictures per second, ${status.frameMs} ms each` : 'Turn on your camera in Meet to see the speed.'}</p>
    {@render toggle('Show debug overlay', 'hudEnabled')}
    <p class="hint">Cloak lowers its quality by itself when your computer is busy. Still slow? Plug in the charger, and use fewer effects at once: hands, body and avatars cost the most.</p>
    <details>
      <summary>Make Chrome use the stronger graphics chip</summary>
      <p class="hint">Many laptops have two, and Chrome often gets the weaker one. In Windows, open Settings › System › Display › Graphics, choose Google Chrome (add it if it is missing) and set it to High performance. Then close Chrome completely and open it again. It uses more battery, so keep the charger in.</p>
    </details>
  </section>
  <section>
    <h2>Privacy</h2>
    <p class="hint">Video and effects are processed on this computer. The room photo is stored only in this browser.</p>
    <p class="hint">If Cloak fails while you are invisible, it sends your normal video and warns you. Do not rely on it to hide something sensitive.</p>
    <details>
      <summary>What Cloak keeps in this browser</summary>
      <p class="hint">Your settings, the room photos, and the pictures, sounds and avatars that you added. Also some numbers about how your face moves and how your snap sounds, if you taught Cloak those. Never your video or your voice. None of it leaves this computer, and nobody you give Cloak to gets any of it.</p>
    </details>
    <div class="actions">
      <button onclick={forgetRoom}>Delete room photos</button>
      <button class:warn={sure} onclick={forgetAll}>{sure ? 'Really delete everything?' : 'Delete all my data'}</button>
    </div>
    {#if forgotten}<p class="hint" role="status">{forgotten}</p>{/if}
  </section>
  <Backup {settings} {patch} />
  <section>
    <h2>Help</h2>
    <details><summary>There is no Cloak Camera in Meet</summary><p class="hint">Refresh the Meet tab. Cloak only reaches tabs that were opened after it was installed or updated.</p></details>
    <details><summary>I can see an outline or a patch where I sit</summary><p class="hint">Capture the room again (Alt+C) in the light you have now. Turn off Meet’s own effects and lighting. Then raise Edge coverage in the Vanish tab.</p></details>
    <details><summary>Voice commands do nothing</summary><p class="hint">Hold Alt+V, wait for “Listening”, speak, let go. The words Cloak heard appear on the Meet page. The list of commands is in the Control tab.</p></details>
    <details><summary>Others do not hear my sounds or changed voice</summary><p class="hint">Choose Cloak Mic in Meet, unmute, and turn off Meet’s noise cancellation.</p></details>
    <button onclick={() => patch({ onboarded: false })}>Show the first steps again</button>
  </section>
  {/if}
  </div>
  {/if}
</main>
