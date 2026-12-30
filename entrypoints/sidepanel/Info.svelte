<script lang="ts">
  import { GUIDES, type GuideName } from '../../src/ui/guides';

  /** The "i": press it for what to do, step by step. */
  let { guide }: { guide: GuideName } = $props();
  const id = $props.id();
  const g = $derived(GUIDES[guide]);
  let open = $state(false);
</script>

<button type="button" class="info" aria-label="How to use it" title={`${GUIDES[guide].title}: how to`} popovertarget="{id}-guide">i</button>
<div popover id="{id}-guide" class="guide" role="dialog" aria-label={open ? g.title : undefined} onbeforetoggle={(e) => (open = e.newState === 'open')}>
  {#if open}
    <div class="title">
      <h2>{g.title}</h2>
      <button type="button" popovertarget="{id}-guide" popovertargetaction="hide" aria-label="Close">✕</button>
    </div>
    <ol>
      {#each g.steps as step (step)}<li>{step}</li>{/each}
    </ol>
    {#if 'tip' in g}<p class="hint">{g.tip}</p>{/if}
  {/if}
</div>

<style>
  .info {
    display: inline-grid;
    place-items: center;
    flex: none;
    width: 24px;
    height: 24px;
    padding: 0;
    border-radius: 50%;
    color: var(--accent);
    font:
      italic 600 14px/1 Georgia,
      serif;
  }
  .guide {
    width: min(360px, calc(100vw - 24px));
    max-height: calc(100vh - 24px);
    padding: 16px;
    border: 1px solid #ffffff2b;
    border-radius: 14px;
    background: var(--card);
    color: var(--text);
    box-shadow: 0 12px 48px #000c;
    cursor: auto;
  }
  .guide::backdrop {
    background: #0009;
  }
  ol {
    display: grid;
    gap: 8px;
    margin: 12px 0;
    padding-left: 22px;
  }
  li::marker {
    color: var(--accent);
    font-weight: 650;
  }
</style>
