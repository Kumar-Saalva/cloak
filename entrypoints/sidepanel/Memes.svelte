<script lang="ts">
  import { onMount } from 'svelte';
  import Info from './Info.svelte';
  import type { MemeTrigger } from '../../src/memes/match';
  import { IMAGE_TYPES, merge, readFiles, readPack, writePack } from '../../src/memes/pack';
  import { deleteImage, loadImage, saveImage } from '../../src/shared/library';
  import type { Command, Heard, RuntimeMessage, Settings, Status } from '../../src/shared/types';

  let { settings, status, patch, send }: {
    settings: Settings;
    status: Status | null;
    patch: (p: Partial<Settings>) => void;
    send: (c: Command) => void;
  } = $props();

  const triggers = $derived(settings.memeTriggers);
  /** Why a phrase would do nothing now, or that it works. */
  const ready = $derived.by((): { state: string; text: string } => {
    const no = (text: string) => ({ state: 'error', text });
    if (!triggers.length) return { state: 'off', text: 'You have no memes yet. Make your own under Add a meme, or import a pack.' };
    if (!settings.memesEnabled) return { state: 'off', text: 'Meme Mode is off. Switch it on above.' };
    if (!status) return no('Open Meet, or refresh it.');
    if (!status.cameraActive) return no('Turn on Cloak Camera in Meet. Memes pop up on your video.');
    if (status.voice === 'needs-download') return no('Chrome needs a language pack to hear you. It is downloaded once.');
    if (status.voice === 'downloading') return { state: 'downloading', text: 'Downloading the language pack…' };
    if (status.voice === 'unavailable') return no('This Chrome cannot recognise your language on this computer.');
    if (status.voice === 'error') return no(`Speech recognition has a problem: ${status.voiceDetail}`);
    if (status.voice !== 'listening') return { state: 'idle', text: 'Starting to listen…' };
    return { state: 'listening', text: 'Listening. Say one of your phrases.' };
  });
  let heard = $state<(Heard & { key: number; at: number })[]>([]);
  let typed = $state('');
  let message = $state('');
  let thumbs = $state<Record<string, string>>({});
  let draft = $state({ phrase: '', aliases: '', emoji: '' });
  let draftFile = $state<File | null>(null);
  let aliasFor = $state<string>('');

  const save = (list: MemeTrigger[]): void => patch({ memeTriggers: list });
  const edit = (id: string, p: Partial<MemeTrigger>): void =>
    save(triggers.map((t) => (t.id === id ? { ...t, ...p } : t)));
  const split = (text: string): string[] => text.split(',').map((s) => s.trim()).filter(Boolean);

  // Stickers are shown from the library, which is on this computer.
  $effect(() => {
    for (const { popup } of triggers)
      if (popup.type === 'image' && !(popup.id in thumbs)) {
        const { id } = popup;
        thumbs[id] = '';
        void loadImage(id).then((f) => (thumbs[id] = f ? URL.createObjectURL(f) : ''));
      }
  });

  const remove = (t: MemeTrigger): void => {
    save(triggers.filter((x) => x.id !== t.id));
    if (t.popup.type === 'image') void deleteImage(t.popup.id);
  };

  const add = async (): Promise<void> => {
    const phrases = split(draft.phrase);
    const [first] = phrases;
    if (!first || (!draft.emoji.trim() && !draftFile)) return void (message = 'Give it a phrase, and an emoji or a picture.');
    const popup = draftFile
      ? ({ type: 'image', id: await saveImage(draftFile) } as const)
      : ({ type: 'emoji', text: draft.emoji.trim() } as const);
    save([...triggers, { id: crypto.randomUUID(), phrases, aliases: split(draft.aliases), popup, enabled: true, sound: false }]);
    draft = { phrase: '', aliases: '', emoji: '' };
    draftFile = null;
    message = `Added “${first}”.`;
  };

  const importPack = async (input: HTMLInputElement): Promise<void> => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      const added = await readPack(new Uint8Array(await file.arrayBuffer()), saveImage);
      const gone = triggers.filter((t) => added.some((a) => a.id === t.id));
      save(merge(triggers, added));
      for (const t of gone) if (t.popup.type === 'image') void deleteImage(t.popup.id);
      message = `Imported ${added.length} memes.`;
    } catch (e) {
      message = e instanceof Error ? e.message : 'This pack could not be read.';
    }
  };
  const exportPack = async (): Promise<void> => {
    const url = URL.createObjectURL(new Blob([await writePack(triggers, loadImage)], { type: 'application/zip' }));
    Object.assign(document.createElement('a'), { href: url, download: 'cloak-memes.zip' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  /** `pnpm dev` only: the private stickers straight from their folder. */
  const devPack = async (): Promise<void> => {
    if (!import.meta.env.DEV || triggers.some((t) => t.popup.type === 'image')) return;
    const get = async (name: string) => new Uint8Array(await (await fetch(`/dev-stickers/${name}`)).arrayBuffer());
    const json = await get('triggers.json');
    const list = (JSON.parse(new TextDecoder().decode(json)) as { triggers: { popup: { file?: string } }[] }).triggers;
    const files = new Map([['triggers.json', json]]);
    for (const { popup } of list) if (popup.file) files.set(popup.file, await get(popup.file));
    save(merge(settings.memeTriggers, await readFiles(files, saveImage)));
  };

  /** The heard words, cut into parts that did and did not match. */
  const parts = (h: Heard): { text: string; id: string | null }[] => {
    const out: { text: string; id: string | null }[] = [];
    let at = 0;
    for (const m of h.matches) {
      if (m.from > at) out.push({ text: h.words.slice(at, m.from).join(' '), id: null });
      out.push({ text: h.words.slice(m.from, m.to).join(' '), id: m.id });
      at = m.to;
    }
    if (at < h.words.length) out.push({ text: h.words.slice(at).join(' '), id: null });
    return out;
  };
  /** A phrase is short, so only the end of a long sentence is offered. */
  const candidate = (h: Heard): string => h.words.slice(-3).join(' ');
  /** The meme that new words are for. */
  const target = $derived(triggers.find((x) => x.id === aliasFor) ?? triggers[0]);
  const addAlias = (alias: string): void => {
    const t = target;
    if (!t || !alias || t.aliases.includes(alias)) return;
    edit(t.id, { aliases: [...t.aliases, alias] });
    end({ step: 'done', text: `Added. “${alias}” now also sets off “${t.phrases[0]}”.`, undo: { id: t.id, alias } });
  };

  // --- Record a word: whatever Chrome hears next becomes one of the meme's words ---
  type Recording =
    | { step: 'wait' | 'say'; text: string }
    | { step: 'done'; text: string; undo?: { id: string; alias: string } }
    | { step: 'failed'; text: string };
  let recording = $state<Recording | null>(null);
  const isRecording = $derived(recording?.step === 'wait' || recording?.step === 'say');
  let recordTimer: ReturnType<typeof setTimeout> | undefined;
  /** What was being said when the recording began is not the word. */
  let skipFirst = false;
  /** More words than this are a sentence, which nobody says the same way twice. */
  const MAX_WORDS = 6;
  /** Cloak listens to short words a second time, and that is the better answer. It comes this much later. */
  const SECOND_MS = 1500;
  let firstAnswer: ReturnType<typeof setTimeout> | undefined;

  const end = (r: Recording | null): void => {
    clearTimeout(recordTimer);
    clearTimeout(firstAnswer);
    recording = r;
  };
  const askFor = (text: string): void => {
    end({ step: 'say', text });
    recordTimer = setTimeout(
      () => end({ step: 'failed', text: 'Nothing was heard. Check the mic chosen in Cloak, then try again.' }),
      12_000,
    );
  };
  const record = (): void => {
    if (isRecording) return end(null);
    // Chrome's recogniser starts again when Meme Mode is switched on.
    const from = Date.now() + (settings.memesEnabled ? 0 : 1500);
    if (!settings.memesEnabled) patch({ memesEnabled: true });
    end({ step: 'wait', text: 'Getting ready…' });
    const wait = (): void => {
      if (Date.now() >= from) {
        if (ready.state === 'listening') {
          const last = heard[0];
          skipFirst = !!last && last.who === 'me' && !last.final && Date.now() - last.at < 2000;
          return askFor(`Say the word for “${target?.phrases[0]}” now.`);
        }
        if (ready.state === 'error') return end({ step: 'failed', text: ready.text });
        if (Date.now() - from > 15_000) return end({ step: 'failed', text: 'Chrome did not start listening. Try again.' });
      }
      recordTimer = setTimeout(wait, 200);
    };
    wait();
  };
  const recorded = (h: Heard): void => {
    if (recording?.step !== 'say' || h.who !== 'me' || !h.final || !target) return;
    if (skipFirst && !h.lone) return void (skipFirst = false);
    clearTimeout(firstAnswer);
    if (h.lone || h.words.length > MAX_WORDS) learnFrom(h);
    else firstAnswer = setTimeout(() => learnFrom(h), SECOND_MS);
  };
  const learnFrom = (h: Heard): void => {
    if (!target) return;
    const said = h.words.join(' ');
    if (h.words.length > MAX_WORDS) return askFor(`That was a whole sentence: “${said}”. Say only the word or phrase.`);
    const known = h.matches.some((m) => m.id === target.id);
    if (known) return end({ step: 'done', text: `“${said}” already sets off “${target.phrases[0]}”.` });
    const other = triggers.find((t) => t.id === h.matches[0]?.id);
    if (other) return end({ step: 'failed', text: `Chrome heard “${said}”, which already sets off “${other.phrases[0]}”. Try another word.` });
    addAlias(said);
  };
  const undo = ({ id, alias }: { id: string; alias: string }): void => {
    const t = triggers.find((x) => x.id === id);
    if (t) edit(id, { aliases: t.aliases.filter((a) => a !== alias) });
    end({ step: 'done', text: `“${alias}” was removed again.` });
  };

  onMount(() => {
    void devPack().catch(() => undefined);
    let key = 0;
    const listen = (m: RuntimeMessage): void => {
      if (m.type !== 'heard' || !m.heard.words.length) return;
      const last = heard[0];
      // An unfinished sentence is replaced by its next version.
      const again = last && last.who === 'me' && m.heard.lone && !last.lone && Date.now() - last.at < 3000;
      // What was understood the first time stays.
      if (again && last.matches.length) return m.heard.final ? recorded(m.heard) : undefined;
      const same = again || (last && !last.final && last.who === m.heard.who);
      heard = [{ ...m.heard, key: same ? last.key : ++key, at: Date.now() }, ...(same ? heard.slice(1) : heard)].slice(0, 5);
      recorded(m.heard);
    };
    chrome.runtime.onMessage.addListener(listen);
    return () => {
      clearTimeout(recordTimer);
      chrome.runtime.onMessage.removeListener(listen);
    };
  });
</script>

<section>
  <div class="title">
    <div class="head"><h2>Meme Mode</h2><Info guide="memes" /></div>
    <input type="checkbox" role="switch" aria-label="Meme Mode" checked={settings.memesEnabled} onchange={(e) => patch({ memesEnabled: e.currentTarget.checked })} />
  </div>
  <p class="hint">Say a phrase and its meme pops up on your video for everyone. No “Cloak” or key needed. Alt+Shift+M switches it.</p>
  <p class="state" data-state={ready.state}>{ready.text}</p>
  {#if settings.memesEnabled && status?.voice === 'needs-download'}
    <button class="primary" onclick={() => send({ type: 'installVoice' })}>Download language pack</button>
  {/if}
  {#if triggers.some((t) => t.enabled)}
    <p class="hint">You can say: {triggers.filter((t) => t.enabled).map((t) => `“${t.phrases[0]}”`).join(', ')}.</p>
  {/if}
  {#if !triggers.some((t) => t.popup.type === 'image')}
    <div class="params">
      <p>Do you have a sticker pack? Its pictures and phrases work only after you import it here.</p>
      <label class="row"><span>Import it (.zip)</span><input type="file" accept=".zip" onchange={(e) => importPack(e.currentTarget)} /></label>
    </div>
  {/if}
  <label class="row">
    <span>Who can set them off</span>
    <select value={settings.memeWho} onchange={(e) => patch({ memeWho: e.currentTarget.value as Settings['memeWho'] })}>
      <option value="me">Only me</option>
      <option value="call">Anyone in the call</option>
    </select>
  </label>
  {#if settings.memeWho === 'call'}
    <p class="state" data-state={status?.memes.source === 'captions' || status?.memes.source === 'audio' ? 'listening' : 'error'}>
      {status?.memes.source === 'captions'
        ? 'Reading Meet’s captions'
        : status?.memes.source === 'audio'
          ? 'Listening to the call on this computer'
          : 'Turn on Meet captions (CC) to let others trigger memes'}
    </p>
    <p class="hint">What others say is matched here and forgotten at once. It is not stored or sent anywhere.</p>
    <details>
      <summary>Captions not found?</summary>
      <label class="row">
        <span>CSS selector</span>
        <input type="text" placeholder="Automatic" value={settings.captionSelector} onchange={(e) => patch({ captionSelector: e.currentTarget.value.trim() })} />
      </label>
    </details>
  {/if}
  {#if status?.memes.last}
    <p class="state" data-state="listening">Last: {status.memes.last.name} · set off by {status.memes.last.who === 'me' ? 'Me' : 'Call'}</p>
  {/if}
  <label class="row">
    <span>Pause before the same meme again</span>
    <input type="range" min="0.5" max="10" step="0.5" value={settings.memeCooldownS} onchange={(e) => patch({ memeCooldownS: e.currentTarget.valueAsNumber })} />
    <output>{settings.memeCooldownS} s</output>
  </label>

  <details open>
    <summary>Try it</summary>
    {#if triggers.length}
      <div class="params">
        <label class="row">
          <span>Teach a word to</span>
          <select bind:value={aliasFor} disabled={isRecording}>
            {#each triggers as t, i (t.id)}<option value={i ? t.id : ''}>{t.popup.type === 'emoji' ? `${t.popup.text} ` : ''}{t.phrases[0]}</option>{/each}
          </select>
        </label>
        <div class="actions">
          <button class="primary" disabled={!isRecording && !status?.cameraActive} onclick={record}>{isRecording ? 'Stop' : 'Record a word'}</button>
          {#if recording?.step === 'done' && recording.undo}
            {@const last = recording.undo}
            <button onclick={() => undo(last)}>Undo</button>
          {/if}
        </div>
        <div role="status">
          {#if recording}
            <p class="state" data-state={{ wait: 'downloading', say: 'listening', done: 'listening', failed: 'error' }[recording.step]}>{recording.text}</p>
          {:else if !status?.cameraActive}
            <p class="hint">Turn on Cloak Camera in Meet first.</p>
          {:else}
            <p class="hint">Press it and say the word once. Whatever Chrome hears then sets off this meme too.</p>
          {/if}
        </div>
      </div>
    {/if}
    <form class="row" onsubmit={(e) => { e.preventDefault(); send({ type: 'say', text: typed }); }}>
      <input class="grow" type="text" aria-label="Phrase to test" placeholder="Or type a phrase to test" bind:value={typed} />
      <button disabled={!settings.memesEnabled || !status?.cameraActive || !typed.trim()}>Test</button>
    </form>
    {#each heard as h (h.key)}
      <div class="heard">
        <p>
          <small>{h.who === 'me' ? 'Me' : 'Call'}</small>
          {#each parts(h) as p, i (i)}{#if p.id}<mark>{p.text}</mark>{:else}{p.text}{/if}{' '}{/each}
        </p>
        {#if !h.matches.length && h.final && !triggers.some((t) => t.aliases.includes(candidate(h)))}
          <button onclick={() => addAlias(candidate(h))}>Add “{candidate(h)}” to “{target?.phrases[0]}”</button>
        {/if}
      </div>
    {:else}
      <p class="hint">Everything Chrome hears you say appears here, with the words that set off a meme marked.</p>
    {/each}
  </details>

  {#if triggers.length}
  <details>
    <summary>Memes <small>{triggers.filter((t) => t.enabled).length} on</small></summary>
    {#each triggers as t (t.id)}
      <div class="params">
        <div class="row">
          {#if t.popup.type === 'emoji'}<span class="thumb">{t.popup.text}</span>
          {:else if thumbs[t.popup.id]}<img class="thumb" src={thumbs[t.popup.id]} alt="" />{/if}
          <span>{t.phrases.join(', ')}</span>
          <input type="checkbox" role="switch" aria-label={`${t.phrases[0]} on`} checked={t.enabled} onchange={(e) => edit(t.id, { enabled: e.currentTarget.checked })} />
        </div>
        <label class="row"><span class="hint">Also when it hears</span><input type="text" value={t.aliases.join(', ')} onchange={(e) => edit(t.id, { aliases: split(e.currentTarget.value) })} /></label>
        <div class="row">
          <label class="row grow"><input type="checkbox" checked={t.sound} onchange={(e) => edit(t.id, { sound: e.currentTarget.checked })} /><span>Pop sound</span></label>
          <button onclick={() => remove(t)}>Delete</button>
        </div>
      </div>
    {/each}
  </details>
  {/if}

  <details open={!triggers.length}>
    <summary>Add a meme</summary>
    <label class="row"><span>Phrase</span><input type="text" placeholder="good morning" bind:value={draft.phrase} /></label>
    <label class="row"><span>Other spellings</span><input type="text" placeholder="separated by commas" bind:value={draft.aliases} /></label>
    <label class="row"><span>Emoji</span><input type="text" placeholder="🌞" bind:value={draft.emoji} /></label>
    <label class="row"><span>Or a picture</span><input type="file" accept={IMAGE_TYPES.join(',')} onchange={(e) => (draftFile = e.currentTarget.files?.[0] ?? null)} /></label>
    <button onclick={add}>Add meme</button>
  </details>

  <details>
    <summary>Share packs</summary>
    <label class="row"><span>Import (.zip)</span><input type="file" accept=".zip" onchange={(e) => importPack(e.currentTarget)} /></label>
    <button onclick={exportPack}>Export my memes</button>
    <p class="hint">Only share stickers of people who are fine with it.</p>
  </details>
  {#if message}<p class="hint" role="status">{message}</p>{/if}
</section>
