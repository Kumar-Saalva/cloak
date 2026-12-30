<script lang="ts">
  import type { Command, Intent, Settings, Status } from '../../src/shared/types';

  /** The first steps, one at a time. Those that can be checked tick themselves. */
  let { settings, status, patch, send }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    send: (c: Command) => void;
  } = $props();

  let step = $state(0);
  let vanished = $state(false);
  $effect(() => {
    if (status && status.mode !== 'none') vanished = true;
  });
  const live = $derived(status?.cameraActive === true && status.loaded);
  const intent = (i: Intent): void => send({ type: 'intent', intent: i, source: 'ui' });
  const voiceReady = $derived(status?.voice === 'listening' || status?.voice === 'idle');
  const steps = $derived([
    { title: 'How Cloak works', done: true },
    { title: 'Choose Cloak in Meet', done: status?.cameraActive === true },
    { title: 'Photograph the empty room', done: status?.capture === 'ready' },
    { title: 'Get voice commands ready', done: voiceReady },
    { title: 'Set up your face', done: settings.faceCalibration !== null },
    { title: 'Vanish', done: vanished },
  ]);
  const current = $derived(steps[step]);
  const finish = (): void => patch({ onboarded: true });
  let heading = $state<HTMLElement | null>(null);
  const go = (to: number): void => {
    step = to;
    // Screen readers and keyboards continue at the new step.
    queueMicrotask(() => heading?.focus());
  };
</script>

<section class="welcome" aria-label="First steps">
  <div class="title">
    <p class="hint">Step {step + 1} of {steps.length}</p>
    <button onclick={finish}>Skip</button>
  </div>
  <ol class="dots" aria-hidden="true">
    {#each steps as s, i (s.title)}<li data-on={i === step} data-done={s.done && i < step}></li>{/each}
  </ol>
  <h2 bind:this={heading} tabindex="-1">{current?.title}</h2>

  {#if step === 0}
    <p>Cloak sits between your camera and Google Meet. It changes your picture, and everyone in the call sees the result.</p>
    <p>All of it happens on this computer. Your video, your voice and the photo of your room are never uploaded by Cloak.</p>
    <p class="hint">If Cloak ever fails, it sends your normal video and warns you. So never rely on it to hide something sensitive.</p>
  {:else if step === 1}
    <p>Open a Meet call, then open Settings there and choose:</p>
    <p><b>Video › Cloak Camera</b><br /><b>Audio › Cloak Mic</b></p>
    <p class="state" data-state={status?.cameraActive ? 'listening' : ''}>{status?.cameraActive ? 'Cloak Camera is on' : status ? 'Waiting for Cloak Camera…' : 'Waiting for Meet. If it is open already, refresh it.'}</p>
    <p class="state" data-state={status?.micActive ? 'listening' : ''}>{status?.micActive ? 'Cloak Mic is on' : 'Waiting for Cloak Mic…'}</p>
    <label class="row">
      <span>Works with</span>
      <select value={settings.cameraMode} onchange={(e) => patch({ cameraMode: e.currentTarget.value as Settings['cameraMode'] })}>
        <option value="virtual">“Cloak Camera” only</option>
        <option value="transparent">Every camera and mic</option>
      </select>
    </label>
    <p class="hint">“Cloak Camera only” is safer: if anything goes wrong, you pick your real camera in Meet.</p>
  {:else if step === 2}
    <p>Cloak shows this photo in your place when you vanish. Press the button, then step out of the picture until the countdown ends and Cloak says it is saved.</p>
    <button class="primary" disabled={!live} onclick={() => intent('capture')}>{status?.capture === 'ready' ? 'Do it again' : 'Capture room'}</button>
    <p class="state" data-state={status?.capture === 'ready' ? 'listening' : ''}>
      {status?.capture === 'ready' ? 'The room is saved' : status?.capture === 'waiting' ? 'Step out of the picture' : status?.capture === 'capturing' ? 'Stay out…' : live ? 'No photo yet' : 'Turn on Cloak Camera in Meet first'}
    </p>
  {:else if step === 3}
    <p>Hold <kbd>Alt+V</kbd> while Meet is open and say “vanish” or “return”. Others do not hear it.</p>
    <p class="state" data-state={voiceReady ? 'listening' : ''}>
      {voiceReady ? 'Ready' : status?.voice === 'downloading' ? 'Downloading…' : status?.voice === 'needs-download' ? 'Needs a language pack from Chrome, once' : status?.voice === 'unavailable' ? 'This Chrome has no speech pack for your language' : 'Turn on Cloak Camera in Meet first'}
    </p>
    {#if status?.voice === 'needs-download'}<button class="primary" onclick={() => send({ type: 'installVoice' })}>Download language pack</button>{/if}
    <p class="hint">Chrome understands speech on this computer. ✌ held up for half a second works too.</p>
  {:else if step === 4}
    <p>Optional. Ten seconds of making faces teach Cloak how far yours moves, for avatars, fire breath and expressions. Follow the words over the Meet page.</p>
    <button class="primary" disabled={!live} onclick={() => send({ type: 'calibrate' })}>{settings.faceCalibration ? 'Do it again' : 'Set up my face'}</button>
    <p class="state" data-state={settings.faceCalibration ? 'listening' : ''}>{settings.faceCalibration ? 'Saved' : live ? 'Not done yet' : 'Turn on Cloak Camera in Meet first'}</p>
  {:else}
    <p>Press the button, hold Alt+V and say “vanish”, or press <kbd>Alt+X</kbd>. The same again brings you back.</p>
    <button class="primary" disabled={!live || !status?.canHide} onclick={() => intent('toggle')}>{status?.mode === 'none' || !status ? 'Vanish' : 'Return'}</button>
    {#if vanished}<p class="state" data-state="listening">It works</p>{/if}
  {/if}

  <div class="title">
    <button disabled={step === 0} onclick={() => go(step - 1)}>Back</button>
    {#if step < steps.length - 1}
      <button class:primary={current?.done} onclick={() => go(step + 1)}>{current?.done ? 'Next' : 'Next, do this later'}</button>
    {:else}
      <button class:primary={vanished} onclick={finish}>Finish</button>
    {/if}
  </div>
</section>
