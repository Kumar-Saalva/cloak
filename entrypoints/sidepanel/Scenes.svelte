<script lang="ts">
  import EffectGroup from './EffectGroup.svelte';
  import Info from './Info.svelte';
  import { EFFECTS } from '../../src/effects';
  import type { Intent, Settings, Status } from '../../src/shared/types';
  import { allScenes, withoutScene } from '../../src/state/scenes';
  import { tip } from '../../src/ui/keywords';

  let { settings, status, patch, intent }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    intent: (i: Intent) => void;
  } = $props();

  const live = $derived(status?.cameraActive === true);
  const on = $derived(new Set(status?.effects ?? []));
  const behind = EFFECTS.filter((e) => e.category === 'background');
  const parts = [
    { name: 'Backgrounds', stop: 'backdrop', effects: behind.filter((e) => e.tag !== 'weather') },
    { name: 'Weather', stop: 'weather', effects: behind.filter((e) => e.tag === 'weather') },
  ] as const;

  let editing = $state(false);
  let sceneName = $state('');
  const scenes = $derived(allScenes(settings));
  /** The scenes as they were before the last deletion. */
  let undo = $state.raw<{ name: string; before: Pick<Settings, 'scenes' | 'hiddenScenes'> } | null>(null);
  const removeScene = (name: string): void => {
    undo = { name, before: { scenes: settings.scenes, hiddenScenes: settings.hiddenScenes } };
    patch(withoutScene(settings, name));
  };
  const isOn = (name: string): boolean => {
    const scene = scenes.find((s) => s.name === name);
    if (!scene || !status) return false;
    const ids = scene.effects.map((e) => e.id).filter((id) => !EFFECTS.find((e) => e.id === id)?.seconds);
    return (
      status.mode === scene.mode &&
      ids.length + (scene.mode === 'none' ? 0 : 1) > 0 &&
      ids.length === on.size &&
      ids.every((id) => on.has(id))
    );
  };
  const saveScene = (): void => {
    const name = sceneName.trim().toLowerCase();
    if (!name || !status) return;
    const effects = status.effects
      .filter((id) => !EFFECTS.find((e) => e.id === id)?.seconds)
      .map((id) => ({ id, params: { ...settings.effectParams[id] } }));
    patch({ scenes: [...settings.scenes.filter((s) => s.name !== name), { name, mode: status.mode, effects }] });
    sceneName = '';
  };
</script>

<section>
  <div class="title">
    <div class="head"><h2>Scenes</h2><Info guide="scene" /></div>
    <button aria-pressed={editing} onclick={() => (editing = !editing)}>{editing ? 'Done' : 'Edit'}</button>
  </div>
  <div class={editing ? 'list' : 'modes'}>
    {#each scenes as s (s.name)}
      <div class="tile">
        <button class="scene" aria-pressed={isOn(s.name)} disabled={!live} title={tip(`scene ${s.name}`)} onclick={() => intent(isOn(s.name) ? `end:${s.name}` : `scene:${s.name}`)}>
          {s.name.charAt(0).toUpperCase() + s.name.slice(1)}{#if s.about}<small>{s.about}</small>{/if}
        </button>
        {#if editing}<button aria-label={`Delete scene ${s.name}`} onclick={() => removeScene(s.name)}>Delete</button>{/if}
      </div>
    {/each}
  </div>
  {#if undo}
    <p class="row"><span>Deleted “{undo.name}”</span><button onclick={() => { if (undo) patch(undo.before); undo = null; }}>Undo</button></p>
  {/if}
  {#if settings.hiddenScenes.length}
    <button onclick={() => { patch({ hiddenScenes: [] }); undo = null; }}>Bring back Cloak’s own scenes</button>
  {/if}
  <form class="row" onsubmit={(x) => { x.preventDefault(); saveScene(); }}>
    <input class="grow" type="text" maxlength="30" aria-label="Name for a new scene" placeholder="Name for what is on now" bind:value={sceneName} />
    <button disabled={!live || !sceneName.trim()}>Save</button>
  </form>
  <p class="hint">A scene is a ready-made mix of a background, weather and effects. Say “scene {scenes[0]?.name ?? 'wizard'}” to start it, and “scene {scenes[0]?.name ?? 'wizard'} return” to end it.</p>
</section>

{#each parts as part (part.name)}
  <section>
    <div class="title">
      <h2>{part.name}</h2>
      <button disabled={!part.effects.some((e) => on.has(e.id))} aria-label={`Clear ${part.name.toLowerCase()}`} onclick={() => { for (const e of part.effects) if (on.has(e.id)) intent(`off:${e.id}`); }}>Clear</button>
    </div>
    <EffectGroup effects={part.effects} {settings} {status} {patch} {intent} />
  </section>
{/each}
