<script lang="ts">
  import { decodeLine, LINE_RATE, loadLine } from '../../src/audio/line';
  import { deleteImage, saveImage } from '../../src/shared/library';
  import type { Settings } from '../../src/shared/types';

  let { settings, patch }: { settings: Settings; patch: (p: Partial<Settings>) => void } = $props();
  let problem = $state('');
  let ctx: AudioContext | null = null;
  let playing: AudioBufferSourceNode | null = null;

  const choose = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    problem = '';
    if (file.size > 30 * 1024 * 1024) return void (problem = 'That file is over 30 MB. Choose a shorter one.');
    try {
      await decodeLine(file);
    } catch {
      return void (problem = 'Chrome cannot play the sound in that file. Try an MP3 or WAV.');
    }
    const old = settings.snapLineId;
    patch({ snapLineId: await saveImage(file) });
    if (old) void deleteImage(old);
  };
  const reset = (): void => {
    const old = settings.snapLineId;
    patch({ snapLineId: '' });
    if (old) void deleteImage(old);
  };
  const play = async (): Promise<void> => {
    problem = '';
    try {
      ctx ??= new AudioContext();
      playing?.stop();
      const samples = await loadLine(settings.snapLineId);
      const buffer = ctx.createBuffer(1, samples.length, LINE_RATE);
      buffer.copyToChannel(samples, 0);
      const gain = new GainNode(ctx, { gain: settings.snapLineVolume });
      playing = new AudioBufferSourceNode(ctx, { buffer });
      playing.connect(gain).connect(ctx.destination);
      playing.start();
    } catch {
      problem = 'The sound could not be played. Choose it again.';
    }
  };
</script>

<label class="row">
  <span>Say a line when a snap makes you vanish</span>
  <input type="checkbox" role="switch" checked={settings.snapLine} onchange={(e) => patch({ snapLine: e.currentTarget.checked })} />
</label>
{#if settings.snapLine}
  <label class="row">
    <span>Line volume</span>
    <input type="range" min="0" max="1" step="0.05" value={settings.snapLineVolume} onchange={(e) => patch({ snapLineVolume: e.currentTarget.valueAsNumber })} />
    <output>{Math.round(settings.snapLineVolume * 100)}%</output>
  </label>
  <label class="row">
    <span>{settings.snapLineId ? 'Your own sound. Replace it' : 'Use my own sound'}</span>
    <input type="file" accept="audio/*,video/mp4,video/webm" onchange={(e) => choose(e.currentTarget)} />
  </label>
  <div class="actions">
    <button onclick={play}>Play</button>
    {#if settings.snapLineId}<button onclick={reset}>Back to Cloak’s voice</button>{/if}
  </div>
  {#if problem}<p class="hint warn">{problem}</p>{/if}
  <p class="hint">Others hear it through Cloak Mic; you do not. It plays for a finger snap only, up to 6 seconds, and stops when you come back.</p>
{/if}
