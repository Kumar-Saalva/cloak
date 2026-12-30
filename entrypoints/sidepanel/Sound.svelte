<script lang="ts">
  import Info from './Info.svelte';
  import { BOARD, type SoundName } from '../../src/audio/sounds';
  import { voiceParams, VOICES, type VoiceName } from '../../src/audio/voices';
  import { decodeLine } from '../../src/audio/line';
  import { deleteImage, saveImage } from '../../src/shared/library';
  import type { Command, Intent, Settings, Status, TransitionName } from '../../src/shared/types';
  import { tip } from '../../src/ui/keywords';
  import { TRANSITIONS } from '../../src/ui/params';

  let { settings, status, patch, intent, send }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    intent: (i: Intent) => void;
    send: (c: Command) => void;
  } = $props();

  const mic = $derived(status?.micActive === true);
  const voices = Object.entries(VOICES) as [VoiceName, (typeof VOICES)[VoiceName]][];
  const now = $derived(status?.voiceFx ?? 'none');
  const change = (name: VoiceName, p: { mix?: number; amount?: number }): void =>
    patch({ voices: { ...settings.voices, [name]: { ...settings.voices[name], ...p } } });

  let chosen = $state<VoiceName>('chipmunk');
  let trialOpen = $state(false);

  let editing = $state(false);
  let message = $state('');
  const add = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    message = '';
    if (file.size > 30 * 1024 * 1024) return void (message = 'That file is over 30 MB. Choose a shorter one.');
    try {
      await decodeLine(file);
    } catch {
      return void (message = 'Chrome cannot play the sound in that file. Try an MP3 or WAV.');
    }
    const name = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim().slice(0, 24) || 'My sound';
    patch({ boardSounds: [...settings.boardSounds, { id: await saveImage(file), name }] });
    message = `Added “${name}”. Say “sound ${name.toLowerCase()}” to play it.`;
  };
  const remove = (id: string): void => {
    patch({ boardSounds: settings.boardSounds.filter((s) => s.id !== id) });
    void deleteImage(id);
  };
  const setTransition = (t: TransitionName, value: string): void => {
    const next = { ...settings.transitionSounds };
    if (value) next[t] = value as SoundName | 'none';
    else delete next[t];
    patch({ transitionSounds: next });
  };
</script>

{#snippet volume(label: string, key: 'boardVolume' | 'whooshVolume')}
  <label class="row">
    <span>{label}</span>
    <input type="range" min="0" max="1" step="0.05" value={settings[key]} onchange={(e) => patch({ [key]: e.currentTarget.valueAsNumber })} />
    <output>{Math.round(settings[key] * 100)}%</output>
  </label>
{/snippet}
{#snippet toggle(label: string, key: 'boardMonitor' | 'boardDuck' | 'whooshEnabled')}
  <label class="row">
    <span>{label}</span>
    <input type="checkbox" role="switch" checked={settings[key]} onchange={(e) => patch({ [key]: e.currentTarget.checked })} />
  </label>
{/snippet}

{#snippet tune(voice: VoiceName)}
  {@const { label, min, max, step } = VOICES[voice].amount}
  {@const { amount, mix } = voiceParams(voice, settings.voices[voice])}
  <label class="row"><span>{label}</span><input type="range" {min} {max} {step} value={amount} onchange={(e) => change(voice, { amount: e.currentTarget.valueAsNumber })} /><output>{amount}</output></label>
  <label class="row"><span>Mix with my own voice</span><input type="range" min="0" max="1" step="0.05" value={mix} onchange={(e) => change(voice, { mix: e.currentTarget.valueAsNumber })} /><output>{Math.round(mix * 100)}%</output></label>
{/snippet}

{#if !mic}
  <section class="notice"><p>Everything here needs <b>Cloak Mic</b>. In Meet, open Settings › Audio and choose it as your microphone.</p></section>
{/if}

<section>
  <div class="head"><h2>Voice changer</h2><Info guide="changer" /></div>
  <div class="modes">
    <button aria-pressed={now === 'none'} disabled={!mic} onclick={() => intent('voice:none')}>My own voice</button>
    {#each voices as [id, v] (id)}
      <button aria-pressed={now === id} disabled={!mic} title={tip(v.voice[0] ?? id)} onclick={() => intent(now === id ? 'voice:none' : `voice:${id}`)}>{v.name}</button>
    {/each}
  </div>
  {#if now !== 'none'}
    <div class="params" role="group" aria-label={VOICES[now].name}>
      <p>{VOICES[now].name}</p>
      {@render tune(now)}
    </div>
  {/if}
  <p class="hint">Others hear the changed voice; you do not hear it yourself. It goes back to normal when you reload Meet.</p>
  <details bind:open={trialOpen}>
    <summary>Hear yourself first</summary>
    <label class="row">
      <span>Voice</span>
      <select bind:value={chosen}>
        {#each voices as [id, v] (id)}<option value={id}>{v.name}</option>{/each}
      </select>
    </label>
    {#if chosen !== now}{@render tune(chosen)}{/if}
    <button class:primary={!status?.trying} disabled={!mic} onclick={() => send({ type: 'tryVoice', voice: status?.trying ? null : chosen })}>{status?.trying ? 'Stop' : 'Hear yourself'}</button>
    <p class="hint" role="status">
      {{ record: 'Speak now, for 4 seconds…', play: 'This is how you would sound.', none: '' }[status?.trying ?? 'none'] ||
        'Speak for 4 seconds, then listen. Others hear nothing until it is over. The recording is not saved.'}
    </p>
  </details>
</section>

<section>
  <div class="title">
    <div class="head"><h2>Soundboard</h2><Info guide="board" /></div>
    <button disabled={!mic} onclick={() => intent('sound:stop')}>Stop sounds</button>
  </div>
  <div class="modes three">
    {#each BOARD as s (s.id)}
      <button disabled={!mic} title={`Say “Hey Cloak, sound ${s.name.toLowerCase()}”`} onclick={() => intent(`sound:${s.id}`)}>{s.name}</button>
    {/each}
    {#each settings.boardSounds as s (s.id)}
      <button disabled={!mic && !editing} class:warn={editing} aria-label={editing ? `Delete sound ${s.name}` : s.name} onclick={() => (editing ? remove(s.id) : intent(`sound:${s.id}`))}>{editing ? `✕ ${s.name}` : s.name}</button>
    {/each}
  </div>
  {@render volume('Volume', 'boardVolume')}
  {@render toggle('Let me hear the sounds too', 'boardMonitor')}
  {@render toggle('Softer while I speak', 'boardDuck')}
  <label class="row"><span>Add my own sound</span><input type="file" accept="audio/*,video/mp4,video/webm" onchange={(e) => add(e.currentTarget)} /></label>
  {#if settings.boardSounds.length}<button aria-pressed={editing} onclick={() => (editing = !editing)}>{editing ? 'Done' : 'Delete my sounds'}</button>{/if}
  {#if message}<p class="hint" role="status">{message}</p>{/if}
  <p class="hint">Your own sounds play for up to 6 seconds. If others miss them, turn off Meet’s noise cancellation.</p>
</section>

<section>
  <h2>Sounds of vanishing</h2>
  {@render toggle('Play a sound when I vanish and return', 'whooshEnabled')}
  {#if settings.whooshEnabled}
    {@render volume('Volume', 'whooshVolume')}
    <details>
      <summary>Which sound for each transition</summary>
      {#each TRANSITIONS as [t, name] (t)}
        <label class="row">
          <span>{name}</span>
          <select value={settings.transitionSounds[t] ?? ''} onchange={(e) => setTransition(t, e.currentTarget.value)}>
            <option value="">Its own sound</option>
            <option value="none">Silent</option>
            {#each BOARD as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
          </select>
        </label>
      {/each}
    </details>
  {/if}
</section>
