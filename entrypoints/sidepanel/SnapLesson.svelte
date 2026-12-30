<script lang="ts">
  import Info from './Info.svelte';
  import type { Command, Settings, Status } from '../../src/shared/types';

  let { settings, status, patch, send }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    send: (c: Command) => void;
  } = $props();

  const lesson = $derived(status?.lesson ?? null);
  const running = $derived(lesson !== null && lesson.step !== 'done' && lesson.step !== 'failed');
  const teach = (on: boolean): void => send({ type: 'teachSnap', on });
</script>

<div class="params">
  <div class="head"><p>Teach Cloak your snap {#if settings.snapTaught}<small>Taught</small>{/if}</p><Info guide="snap" /></div>
  <div role="status">
    {#if lesson?.step === 'snaps'}
      <p class="state" data-state="listening">Step 1 of 2: snap your fingers {lesson.of} times, once a second. Heard {lesson.heard} of {lesson.of}.</p>
      {#if lesson.hint}<p class="hint warn">{lesson.hint}</p>{/if}
    {:else if lesson?.step === 'noises'}
      <p class="state" data-state="listening">Step 2 of 2: no more snaps. Click your tongue, type, tap the desk, talk. {lesson.left} s left.</p>
    {:else if lesson?.step === 'learning'}
      <p class="state" data-state="downloading">Learning…</p>
    {:else if lesson?.step === 'done'}
      {#if lesson.kept}
        <p class="state" data-state="listening">Done. It heard {lesson.before.snaps} of your {lesson.of} snaps before, and {lesson.after.snaps} now.</p>
      {:else}
        <p class="state" data-state="idle">Nothing changed. Cloak heard {lesson.before.snaps} of your {lesson.of} snaps, and learning did not do better.</p>
      {/if}
      {#if lesson.before.noises + lesson.after.noises > 0}
        <p class="hint">Other noises taken for a snap: {lesson.before.noises} before{lesson.kept ? `, ${lesson.after.noises} now` : ''}.</p>
      {/if}
    {:else if lesson?.step === 'failed'}
      <p class="state" data-state="error">{lesson.why}</p>
    {:else}
      <p class="hint">Snaps missed, or other noises set it off? This takes half a minute. Mute yourself in Meet first: Cloak still hears you, the others do not. Your sounds are not kept.</p>
    {/if}
  </div>
  <div class="actions">
    {#if running}
      <button onclick={() => teach(false)}>Stop</button>
    {:else}
      <button disabled={!status?.cameraActive || !status.loaded} onclick={() => teach(true)}>{lesson || settings.snapTaught ? 'Teach it again' : 'Start'}</button>
      {#if settings.snapTaught}<button onclick={() => { patch({ snapTaught: null }); teach(false); }}>Forget my snap</button>{/if}
    {/if}
  </div>
</div>
