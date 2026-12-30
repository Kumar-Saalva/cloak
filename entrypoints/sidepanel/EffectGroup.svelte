<script lang="ts">
  import Info from './Info.svelte';
  import Remix from './Remix.svelte';
  import { AVATARS, OWN } from '../../src/effects/avatar';
  import { withDefaults } from '../../src/effects';
  import type { Param, ParamValue, Registered } from '../../src/effects/types';
  import { translatorOf } from '../../src/ml/translate';
  import { deleteImage, saveImage } from '../../src/shared/library';
  import type { Intent, Settings, Status } from '../../src/shared/types';
  import { guideFor } from '../../src/ui/guides';
  import { tip } from '../../src/ui/keywords';

  /** Buttons for some effects, and under them the controls of those that are on. */
  let { effects, settings, status, patch, intent, starring = false }: {
    effects: readonly Registered[];
    /** The buttons add to the favourites instead of starting something. */
    starring?: boolean;
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    intent: (i: Intent) => void;
  } = $props();

  const id = $props.id();
  const on = $derived(new Set(status?.effects ?? []));
  const live = $derived(status?.cameraActive === true);
  const star = (e: string): void => {
    const { favourites } = settings;
    patch({ favourites: favourites.includes(e) ? favourites.filter((f) => f !== e) : [...favourites, e] });
  };
  /** These need something from the user before they can start. */
  const SETUP = ['nametag', 'image'];
  let opened = $state<string | null>(null);
  let problem = $state('');
  const canTranslate = translatorOf() !== null;

  const values = (e: Registered) => withDefaults(e, settings.effectParams[e.id] ?? {});
  const change = (e: Registered, key: string, value: ParamValue): void =>
    patch({ effectParams: { ...settings.effectParams, [e.id]: { ...settings.effectParams[e.id], [key]: value } } });
  /** Not every Chrome can translate. */
  const params = (e: Registered): [string, Param][] =>
    Object.entries(e.params).filter(([key]) => (key !== 'translate' || canTranslate) && !(e.id === 'avatar' && key === 'who'));

  const FILES = {
    image: { most: 200, setting: 'backdropId' },
    avatar: { most: 60, setting: 'avatarId' },
  } as const;
  const choose = async (kind: keyof typeof FILES, input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    problem = '';
    const { most, setting } = FILES[kind];
    // A VRM file is a binary glTF file, which starts with these letters.
    if (kind === 'avatar' && (await file.slice(0, 4).text()) !== 'glTF') return void (problem = 'Choose a .vrm file.');
    if (kind === 'image' && !/^(image|video)\//.test(file.type)) return void (problem = 'Choose a picture or a video.');
    if (file.size > most * 1024 * 1024) return void (problem = `That file is over ${most} MB. Choose a smaller one.`);
    const old = settings[setting];
    try {
      const saved = await saveImage(file);
      patch(
        kind === 'image'
          ? { backdropId: saved }
          : {
              avatarId: saved,
              effectParams: { ...settings.effectParams, avatar: { ...settings.effectParams.avatar, who: OWN } },
            },
      );
      if (old) void deleteImage(old);
    } catch {
      problem = 'The file could not be saved. Your disk may be full.';
    }
  };
</script>

{#snippet control(e: Registered, key: string, p: Param)}
  {@const value = values(e)[key]}
  <label class="row">
    <span>{p.label}</span>
    {#if p.type === 'range'}
      <input type="range" min={p.min} max={p.max} step={p.step} value={Number(value)} oninput={(x) => change(e, key, x.currentTarget.valueAsNumber)} />
      <output>{value}</output>
    {:else if p.type === 'colour'}
      <input type="color" value={String(value)} onchange={(x) => change(e, key, x.currentTarget.value)} />
    {:else if p.type === 'choice'}
      <select value={String(value)} onchange={(x) => change(e, key, x.currentTarget.value)}>
        {#each p.options as [option, name] (option)}<option value={option}>{name}</option>{/each}
      </select>
    {:else if p.type === 'toggle'}
      <input type="checkbox" role="switch" checked={value === true} onchange={(x) => change(e, key, x.currentTarget.checked)} />
    {:else}
      <input type="text" maxlength={p.maxLength} value={String(value)} onchange={(x) => change(e, key, x.currentTarget.value)} />
    {/if}
  </label>
{/snippet}

<div class="modes">
  {#each effects as e (e.id)}
    {#if starring}
      {@const starred = settings.favourites.includes(e.id)}
      <button aria-pressed={starred} aria-label={`${e.name} as a favourite`} onclick={() => star(e.id)}>{starred ? '★' : '☆'} {e.name}</button>
    {:else}
      {@const guide = guideFor(e.id)}
      <div class="tile" class:guided={guide}>
        <button aria-pressed={on.has(e.id)} disabled={!live} title={tip(e.voice[0] ?? e.id)} onclick={() => intent(e.seconds ? `on:${e.id}` : `flip:${e.id}`)}>{e.name}</button>
        {#if guide}<Info {guide} />{/if}
      </div>
    {/if}
  {/each}
</div>
{#if !starring}
  {#each effects.filter((e) => on.has(e.id) || SETUP.includes(e.id) || opened === e.id) as e (e.id)}
    {#if Object.keys(e.params).length || e.id === 'image'}
      <div class="params" role="group" aria-label={e.name}>
        <p>{e.name}</p>
        {#if e.id === 'image'}
          <label class="row">
            <span>{settings.backdropId ? 'Chosen. Replace it with' : 'Picture or video'}</span>
            <input type="file" accept="image/*,video/*" onchange={(x) => choose('image', x.currentTarget)} />
          </label>
        {:else if e.id === 'avatar'}
          <div class="faces" role="radiogroup" aria-label="Avatar">
            {#each AVATARS as [who, name] (who)}
              <label title={tip(`avatar ${name.toLowerCase()}`)}>
                <input type="radio" name="{id}-avatar" checked={values(e).who === who} onchange={() => change(e, 'who', who)} />
                <img src="/avatars/{who}.webp" alt="" width="64" height="64" />
                <span>{name}</span>
              </label>
            {/each}
            {#if settings.avatarId}
              <label>
                <input type="radio" name="{id}-avatar" checked={values(e).who === OWN} onchange={() => change(e, 'who', OWN)} />
                <span class="own">Mine</span>
                <span>My own</span>
              </label>
            {/if}
          </div>
          <label class="row">
            <span>{settings.avatarId ? 'Replace my own avatar' : 'Use my own avatar (.vrm)'}</span>
            <input type="file" accept=".vrm" onchange={(x) => choose('avatar', x.currentTarget)} />
          </label>
          <p class="hint">It takes your place and copies your head, eyes and mouth. If you leave, it closes its eyes and shows “Away”.</p>
        {:else if e.id === 'remix' || e.id === 'remixhead'}
          <Remix {settings} {status} {patch} {intent} />
        {:else if e.id === 'captions' && on.has(e.id)}
          <p class="state" data-state={status?.captions === 'on' ? 'listening' : 'error'}>
            {{
              off: 'Starting…',
              on: 'Showing what you say to everyone',
              muted: 'Paused while you are muted',
              unknown: 'Choose Cloak Mic in Meet, so that Cloak knows when you are muted',
            }[status?.captions ?? 'off']}
          </p>
        {/if}
        {#if (e.id === 'draw' || e.id === 'strings') && on.has(e.id)}
          <div class="modes">
            <button title="Say “Hey Cloak, undo”" onclick={() => intent('undo')}>Undo</button>
            <button title="Say “Hey Cloak, clear {e.id === 'draw' ? 'drawing' : 'strings'}”" onclick={() => intent('erase')}>Clear</button>
          </div>
        {/if}
        {#if problem && (e.id === 'image' || e.id === 'avatar')}<p class="hint warn" role="alert">{problem}</p>{/if}
        {#each params(e) as [key, p] (key)}{@render control(e, key, p)}{/each}
      </div>
    {/if}
  {/each}
  {#if effects.some((e) => Object.keys(e.params).length)}
    <label class="row">
      <span class="hint">Settings for</span>
      <select value={effects.some((e) => e.id === opened) ? opened : ''} onchange={(x) => (opened = x.currentTarget.value || null)}>
        <option value="">Those that are on</option>
        {#each effects.filter((e) => Object.keys(e.params).length) as e (e.id)}<option value={e.id}>{e.name}</option>{/each}
      </select>
    </label>
  {/if}
{/if}
