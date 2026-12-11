<script lang="ts">
  import { sectionIcon } from './section-icons.ts';

  let { path }: { path: string } = $props();

  const icon = $derived(sectionIcon(path));
</script>

{#if icon}
  <span class="docs-nav-brand docs-nav-section" aria-hidden="true">
    <svg viewBox="0 0 24 24">
      {#each icon.paths as d}
        <path {d} />
      {/each}
    </svg>
  </span>
{/if}
