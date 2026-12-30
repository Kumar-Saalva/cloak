<script lang="ts">
  import EffectGroup from './EffectGroup.svelte';
  import { CATEGORIES, EFFECTS } from '../../src/effects';
  import type { Category } from '../../src/effects/types';
  import type { Intent, Settings, Status } from '../../src/shared/types';
  import { findEffects } from '../../src/ui/search';

  let { settings, status, patch, intent }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    intent: (i: Intent) => void;
  } = $props();

  const on = $derived(new Set(status?.effects ?? []));
  /** Backgrounds and weather are in the Scenes tab. */
  const groups = (Object.entries(CATEGORIES) as [Category, string][])
    .filter(([id]) => id !== 'background')
    .map(([id, name]) => ({ id, name, effects: EFFECTS.filter((e) => e.category === id) }));
  /** Kept here, or a section would fold again whenever something in it changes. */
  const unfolded = $state<Partial<Record<Category, boolean>>>({ face: true });
  let search = $state('');
  let starring = $state(false);
  const found = $derived(findEffects(search));
  const favourites = $derived(
    settings.favourites.map((id) => EFFECTS.find((e) => e.id === id)).filter((e) => e !== undefined),
  );
</script>

<section>
  <div class="title">
    <h2>Effects</h2>
    <button disabled={!on.size && status?.voiceFx === 'none'} onclick={() => intent('normal')}>Clear all</button>
  </div>
  <input type="search" placeholder="Search {EFFECTS.length} effects" aria-label="Search effects" bind:value={search} />
  {#if search.trim()}
    {#if found.length}
      <EffectGroup effects={found} {settings} {status} {patch} {intent} {starring} />
    {:else}
      <p class="hint" role="status">Nothing fits “{search.trim()}”.</p>
    {/if}
  {:else}
    <div class="title">
      <h3>Favourites</h3>
      <button aria-pressed={starring} onclick={() => (starring = !starring)}>{starring ? 'Done' : 'Choose'}</button>
    </div>
    {#if favourites.length}
      <EffectGroup effects={favourites} {settings} {status} {patch} {intent} {starring} />
    {:else if !starring}
      <p class="hint">Press Choose, then the effects that you use most. They will stay here.</p>
    {/if}
    {#if starring}<p class="hint">Press an effect to add or remove its star. Search finds backgrounds and weather too.</p>{/if}
    {#each groups as g (g.id)}
      {@const active = g.effects.filter((e) => on.has(e.id))}
      <details bind:open={unfolded[g.id]}>
        <summary>{g.name}{#if active.length}<small>{active.map((e) => e.name).join(', ')}</small>{/if}</summary>
        <EffectGroup effects={g.effects} {settings} {status} {patch} {intent} {starring} />
        {#if g.id === 'overlay'}
          <label class="row">
            <span>Turn my own view round, so that I can read cards</span>
            <input type="checkbox" role="switch" checked={settings.readableCards} onchange={(x) => patch({ readableCards: x.currentTarget.checked })} />
          </label>
          <p class="hint">Meet shows you yourself in a mirror. Others always see cards the right way round.</p>
        {/if}
      </details>
    {/each}
  {/if}
  <p class="hint">Say any name to start it, and the name with “return” to end only that: “aura”, “aura return”. Colours work too: “aura blue”, “pen red”.</p>
</section>
