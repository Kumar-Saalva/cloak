<script lang="ts">
  import Info from './Info.svelte';
  import type { Command, Intent, Settings, Status } from '../../src/shared/types';
  import { allScenes } from '../../src/state/scenes';
  import type { ExpressionName } from '../../src/triggers/expressions';
  import { FACES, jobs } from '../../src/ui/params';

  let { settings, status, patch, send }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    send: (c: Command) => void;
  } = $props();
  const faces = Object.entries(FACES) as [ExpressionName, string][];
</script>

<section>
  <div class="head"><h2>Expressions</h2><Info guide="face" /></div>
  <label class="row">
    <span>My face starts effects</span>
    <input type="checkbox" role="switch" checked={settings.expressionsEnabled} onchange={(e) => patch({ expressionsEnabled: e.currentTarget.checked })} />
  </label>
  {#if settings.expressionsEnabled}
    {#each faces as [face, label] (face)}
      <label class="row">
        <span>{label}</span>
        <select value={settings.expressions[face]} onchange={(e) => patch({ expressions: { ...settings.expressions, [face]: e.currentTarget.value as Intent } })}>
          {#each jobs(allScenes(settings)) as [job, name] (job)}<option value={job}>{name}</option>{/each}
        </select>
      </label>
    {/each}
  {/if}
  <button disabled={!status?.cameraActive || !status.loaded} onclick={() => send({ type: 'calibrate' })}>
    {settings.faceCalibration ? 'Set up my face again' : 'Set up my face (10 seconds)'}
  </button>
  <p class="hint">Follow the words over the Meet page: relax, open your mouth, raise your eyebrows, smile, close your eyes. Expressions, fire breath and the avatar then fit your face.</p>
  <label class="row">
    <span>Tell me if my eyes stay closed</span>
    <input type="checkbox" role="switch" checked={settings.nudgeEnabled} onchange={(e) => patch({ nudgeEnabled: e.currentTarget.checked })} />
  </label>
  {#if settings.nudgeEnabled}
    <label class="row">
      <span>After</span>
      <input type="range" min="1" max="15" step="1" value={settings.nudgeS} onchange={(e) => patch({ nudgeS: e.currentTarget.valueAsNumber })} />
      <output>{settings.nudgeS} s</output>
    </label>
    <p class="hint">Only you see this message. It is never part of your video.</p>
  {/if}
</section>
