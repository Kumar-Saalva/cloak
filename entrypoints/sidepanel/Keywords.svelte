<script lang="ts">
  import type { Settings } from '../../src/shared/types';
  import { allScenes } from '../../src/state/scenes';
  import { keywords } from '../../src/ui/keywords';

  let { settings }: { settings: Settings } = $props();
  let search = $state('');
  const wanted = $derived(search.trim().toLowerCase());
  const groups = $derived(
    keywords(allScenes(settings), settings.boardSounds, settings.remixPictures)
      .map(([name, list]) => [name, list.filter((k) => `${k.name} ${k.say}`.toLowerCase().includes(wanted))] as const)
      .filter(([, list]) => list.length),
  );
</script>

<details class="keywords">
  <summary>What to say</summary>
  <p class="hint">Say the name to start something. Say the name and “return” to end just that. {settings.voicePrivacy === 'open' ? 'Begin with “Hey Cloak”.' : 'Hold the push-to-talk key while you speak.'}</p>
  <input type="search" placeholder="Find a feature" aria-label="Find a feature" bind:value={search} />
  {#each groups as [name, list] (name)}
    <h3>{name}</h3>
    <table>
      <thead><tr><th>Feature</th><th>Start</th><th>End</th></tr></thead>
      <tbody>
        {#each list as k (k.name)}<tr><td>{k.name}</td><td>{k.say}</td><td>{k.end}</td></tr>{/each}
      </tbody>
    </table>
  {/each}
</details>
