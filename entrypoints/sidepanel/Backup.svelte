<script lang="ts">
  import Info from './Info.svelte';
  import type { Settings } from '../../src/shared/types';
  import { exportSettings, importSettings } from '../../src/state/backup';

  let { settings, patch }: { settings: Settings; patch: (p: Partial<Settings>) => void } = $props();
  let message = $state('');
  let failed = $state(false);
  let share = $state(false);

  const save = (): void => {
    const url = URL.createObjectURL(new Blob([exportSettings(settings, share)], { type: 'application/json' }));
    Object.assign(document.createElement('a'), { href: url, download: 'cloak-settings.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const load = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const { patch: found, skipped } = importSettings(await file.text());
      // Memes with pictures are not in the file, so those that are here stay.
      if (found.memeTriggers)
        found.memeTriggers = [...found.memeTriggers, ...settings.memeTriggers.filter((t) => t.popup.type === 'image')];
      patch(found);
      failed = false;
      message = `Imported ${Object.keys(found).length} settings.${skipped.length ? ` Left out ${skipped.length} that did not fit.` : ''}`;
    } catch (e) {
      failed = true;
      message = e instanceof Error ? e.message : 'That file could not be read.';
    }
  };
</script>

<section>
  <div class="head"><h2>Move my settings</h2><Info guide="move" /></div>
  <label class="row">
    <span>It is for somebody else: leave out what is personal</span>
    <input type="checkbox" role="switch" bind:checked={share} />
  </label>
  <button onclick={save}>Export settings</button>
  <label class="row"><span>Import settings (.json)</span><input type="file" accept=".json,application/json" onchange={(e) => load(e.currentTarget)} /></label>
  {#if message}<p class="hint" class:warn={failed} role="status">{message}</p>{/if}
  <p class="hint">For another computer. Not included: your devices, room photos, and files you added, such as avatars and sounds. Picture memes have their own export in the Memes tab.</p>
</section>
