<script lang="ts">
  import { onDestroy } from 'svelte';
  import { chosen, choosing, picturesOf } from '../../src/effects/pixel-remix/choose';
  import { BUNDLED, MOST_LETTERS, MOST_PICTURES, PICTURE } from '../../src/effects/pixel-remix/look';
  import type { Portrait } from '../../src/effects/pixel-remix/portrait';
  import { prepare, preparedAll, type Crop, type Prepared } from '../../src/effects/pixel-remix/prepare';
  import { forgetPrepared, loadPrepared, savePrepared } from '../../src/effects/pixel-remix/store';
  import { deleteImage, saveImage } from '../../src/shared/library';
  import type { Intent, Settings, Status } from '../../src/shared/types';
  import { tip } from '../../src/ui/keywords';

  /** The gallery of Pixel Remix: choose a picture, or add one. */
  let { settings, status, patch, intent }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    intent: (i: Intent) => void;
  } = $props();

  const group = $props.id();
  const now = $derived(chosen(settings));
  const own = $derived(settings.remixPictures.find((p) => p.id === now));
  const on = $derived(status?.effects.some((e) => e === 'remix' || e === 'remixhead') === true);

  const MOST_MB = 25;
  const SMALLEST = 0.05;
  interface Edit {
    file: File;
    url: string;
    /** Width and height, as parts of the longer side. */
    size: [number, number];
    crop: Crop;
    whole: boolean;
    name: string;
    made: Prepared | null;
  }
  let edit = $state<Edit | null>(null);
  let busy = $state(false);
  let problem = $state('');
  let over = $state(false);
  let ends = false;

  /** A picture as an address for <img>. */
  const drawn = ({ size, rgba }: Portrait): string => {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const data = new Uint8ClampedArray(rgba);
    for (let i = 3; i < data.length; i += 4) data[i] = data[i]! > 127 ? 255 : 0;
    c.getContext('2d')?.putImageData(new ImageData(data, size, size), 0, 0);
    return c.toDataURL();
  };
  const small: Record<string, Promise<string | null>> = {};
  const thumb = (id: string): Promise<string | null> =>
    (small[id] ??= loadPrepared(id).then(
      (p) => p && drawn(p),
      () => null,
    ));

  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Cuts the picture out again. Only the last of several changes counts. */
  const cut = async (crop: Crop | null): Promise<void> => {
    if (!edit) return;
    const mine = ++turn;
    busy = true;
    problem = '';
    try {
      const made = await prepare(edit.file, crop, edit.whole);
      if (mine !== turn || !edit) return;
      edit.made = made;
      if (!crop) edit.crop = made.crop;
    } catch {
      if (mine !== turn || !edit) return;
      edit.made = null;
      problem = 'Nothing to use was found in that part. Move the box.';
    } finally {
      if (mine === turn) busy = false;
      if (ends) preparedAll();
    }
  };
  const later = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => edit && void cut([...edit.crop]), 300);
  };

  const add = async (file: File | null | undefined): Promise<void> => {
    if (!file) return;
    close();
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return void (problem = 'Choose a PNG, JPG or WebP picture.');
    if (file.size > MOST_MB * 1024 * 1024) return void (problem = `That file is over ${MOST_MB} MB. Choose a smaller one.`);
    if (settings.remixPictures.length >= MOST_PICTURES) return void (problem = 'Your gallery is full. Delete a picture first.');
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
    } catch {
      URL.revokeObjectURL(url);
      return void (problem = 'That picture could not be opened.');
    }
    const { naturalWidth: w, naturalHeight: h } = image;
    const long = Math.max(w, h);
    const name = file.name
      .replace(/\.[^.]*$/, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .slice(0, MOST_LETTERS);
    edit = {
      file,
      url,
      size: [w / long, h / long],
      crop: [(w / long - 1) / 2, (h / long - 1) / 2, 1],
      whole: false,
      name: name || 'My picture',
      made: null,
    };
    await cut(null);
  };
  const close = (): void => {
    clearTimeout(timer);
    turn++;
    busy = false;
    problem = '';
    if (edit) URL.revokeObjectURL(edit.url);
    edit = null;
    preparedAll();
  };
  onDestroy(() => {
    ends = true;
    close();
  });

  const save = async (): Promise<void> => {
    if (!edit?.made) return;
    const { file, name, made } = $state.snapshot(edit) as Edit & { made: Prepared };
    const id = crypto.randomUUID();
    try {
      await saveImage(file, id);
      await savePrepared(id, made.portrait);
    } catch {
      problem = 'The picture could not be saved. Your disk may be full.';
      return;
    }
    patch({
      remixPictures: [...settings.remixPictures, { id, name: name.trim() || 'My picture' }],
      ...choosing(id, settings),
    });
    close();
  };
  const remove = (id: string): void => {
    patch({ remixPictures: settings.remixPictures.filter((p) => p.id !== id), ...choosing(PICTURE, settings) });
    void deleteImage(id);
    void forgetPrepared(id);
  };
  const rename = (id: string, name: string): void => {
    if (name.trim())
      patch({ remixPictures: settings.remixPictures.map((p) => (p.id === id ? { id, name: name.trim() } : p)) });
  };

  // The box may leave the picture, since what is beyond it is only empty.
  const move = (to: Crop): void => {
    if (!edit) return;
    const [w, h] = edit.size;
    const side = Math.min(1.5, Math.max(SMALLEST, to[2]));
    const within = (v: number, long: number): number => Math.min(long - side / 4, Math.max(-side * 0.75, v));
    edit.crop = [within(to[0], w), within(to[1], h), side];
    later();
  };
  let frame = $state<HTMLElement>();
  const drag = (e: PointerEvent, corner: boolean): void => {
    if (!edit || !frame) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const [x, y, side] = edit.crop;
    // The longer side of the picture is 1.
    const one = frame.clientWidth / edit.size[0];
    const [fromX, fromY] = [e.clientX, e.clientY];
    target.onpointermove = (m) => {
      const [dx, dy] = [(m.clientX - fromX) / one, (m.clientY - fromY) / one];
      move(corner ? [x, y, side + Math.max(dx, dy)] : [x + dx, y + dy, side]);
    };
    target.onpointerup = target.onpointercancel = () => (target.onpointermove = null);
  };
  const keys = (e: KeyboardEvent): void => {
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!by || !edit) return;
    e.preventDefault();
    const [x, y, side] = edit.crop;
    move([x + by[0]! * 0.02, y + by[1]! * 0.02, side]);
  };
  /** Larger or smaller around its middle. */
  const resize = (to: number): void => {
    if (!edit) return;
    const [x, y, side] = edit.crop;
    move([x + (side - to) / 2, y + (side - to) / 2, to]);
  };
  const place = $derived.by(() => {
    if (!edit) return '';
    const { size, crop } = edit;
    const share = (v: number, of: number): string => `${(100 * v) / of}%`;
    return `left:${share(crop[0], size[0])};top:${share(crop[1], size[1])};width:${share(crop[2], size[0])};height:${share(crop[2], size[1])}`;
  });
  const paste = (e: ClipboardEvent): void => {
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    // The same controls can be on the page twice.
    if (!file || e.defaultPrevented) return;
    e.preventDefault();
    void add(file);
  };
</script>

<svelte:window onpaste={paste} />

<div class="faces" role="radiogroup" aria-label="Picture for Pixel Remix">
  {#each picturesOf(settings.remixPictures) as p (p.id)}
    <label title={tip(`remix ${p.name.toLowerCase()}`)}>
      <input type="radio" name="{group}-picture" checked={now === p.id} onchange={() => patch(choosing(p.id, settings))} />
      {#if BUNDLED.some(([id]) => id === p.id)}
        <img src="/remix/{p.id}.webp" alt="" width="64" height="64" />
      {:else}
        {#await thumb(p.id) then src}
          {#if src}<img {src} alt="" width="64" height="64" />{:else}<span class="own">?</span>{/if}
        {/await}
      {/if}
      <span>{p.name}</span>
    </label>
  {/each}
</div>
{#if own}
  <div class="row">
    <input
      type="text"
      class="grow"
      maxlength={MOST_LETTERS}
      aria-label="Name of this picture"
      value={own.name}
      onchange={(x) => rename(own.id, x.currentTarget.value)}
    />
    <button onclick={() => remove(own.id)}>Delete</button>
  </div>
{/if}

{#if edit}
  <div class="picture" bind:this={frame}>
    <img src={edit.url} alt="What you chose" draggable="false" />
    <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
    <div class="box" style={place} role="group" aria-label="Part of the picture to use. Move it with the arrow keys." tabindex="0" onpointerdown={(e) => drag(e, false)} onkeydown={keys}>
      <div class="corner" role="presentation" onpointerdown={(e) => drag(e, true)}></div>
    </div>
  </div>
  <label class="row">
    <span>Size of the box</span>
    <input type="range" min={SMALLEST} max="1.5" step="0.01" value={edit.crop[2]} oninput={(x) => resize(x.currentTarget.valueAsNumber)} />
  </label>
  <label class="row">
    <span>Keep the background of the picture</span>
    <input type="checkbox" role="switch" checked={edit.whole} onchange={(x) => { if (edit) { edit.whole = x.currentTarget.checked; later(); } }} />
  </label>
  <div class="row">
    <span class="preview" aria-busy={busy}>
      {#if edit.made}<img src={drawn(edit.made.portrait)} alt="How it will be used" width="96" height="96" />{/if}
      <small role="status">{busy ? 'Cutting it out…' : edit.made ? (edit.made.portrait.face ? 'A close-up of the face is easiest to recognise.' : 'This part will be used.') : ''}</small>
    </span>
  </div>
  <label class="row">
    <span>Name, to say it</span>
    <input type="text" maxlength={MOST_LETTERS} bind:value={edit.name} />
  </label>
  {#if !settings.remixPictures.length}
    <p class="hint">Use pictures you're allowed to use, and don't use this to impersonate or bully anyone.</p>
  {/if}
  <div class="modes">
    <button class="primary" disabled={busy || !edit.made} onclick={save}>Add to gallery</button>
    <button onclick={close}>Cancel</button>
  </div>
{:else}
  <label
    class="drop"
    class:over
    ondragover={(e) => { e.preventDefault(); over = true; }}
    ondragleave={() => (over = false)}
    ondrop={(e) => { e.preventDefault(); over = false; void add(e.dataTransfer?.files[0]); }}
  >
    <span>Add a picture: click, drop one here, or paste it</span>
    <input type="file" accept="image/png,image/jpeg,image/webp" aria-label="Add a picture for Pixel Remix" onchange={(x) => { const file = x.currentTarget.files?.[0]; x.currentTarget.value = ''; void add(file); }} />
  </label>
{/if}
{#if problem}<p class="hint warn" role="alert">{problem}</p>{/if}

{#if on}
  <div class="modes">
    <button title="Say “Hey Cloak, remix again”" onclick={() => intent('on:remix=again')}>Replay</button>
    {#if status?.effects.includes('remixhead') && !status.canHide}
      <button onclick={() => intent('capture')}>Capture room</button>
    {/if}
  </div>
  {#if status?.effects.includes('remixhead') && !status.canHide}
    <p class="hint">Only your head changes until Cloak knows the empty room.</p>
  {/if}
  {#if status?.remixHelps}
    <p class="state" data-state="listening">Your clothes are nearly all one shade, so your pixels are evened out</p>
  {/if}
{/if}

<style>
  .picture {
    position: relative;
    overflow: hidden;
    border-radius: 8px;
    background: #0008;
    touch-action: none;
  }
  .picture > img {
    display: block;
    width: 100%;
  }
  .box {
    position: absolute;
    border: 2px solid var(--accent);
    box-shadow: 0 0 0 1000px #000a;
    cursor: move;
  }
  .corner {
    position: absolute;
    right: -2px;
    bottom: -2px;
    width: 20px;
    height: 20px;
    background: var(--accent);
    cursor: nwse-resize;
  }
  .preview {
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 96px;
  }
  .preview small {
    color: var(--muted);
  }
  .preview[aria-busy='true'] img {
    opacity: 0.5;
  }
  .drop {
    position: relative;
    display: grid;
    place-items: center;
    min-height: 52px;
    padding: 8px;
    border: 1px dashed var(--muted);
    border-radius: 10px;
    text-align: center;
    font-size: 13px;
    cursor: pointer;
  }
  .drop:hover,
  .drop.over,
  .drop:focus-within {
    border-color: var(--accent);
    background: #a78bfa24;
  }
  .drop input {
    position: absolute;
    inset: 0;
    width: 100%;
    opacity: 0;
    cursor: pointer;
  }
</style>
