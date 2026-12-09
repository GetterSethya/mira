<script lang="ts">
  import { resolve } from '$app/paths';
  import type { DocsSearchEntry } from '$lib/docs/content';

  let { onNavigate }: { onNavigate?: () => void } = $props();

  let query = $state('');
  let results = $state<Array<DocsSearchEntry>>([]);
  let searcher: ((value: string) => Array<DocsSearchEntry>) | null = null;

  async function ensureSearcher() {
    if (searcher) return;
    const module = await import('$lib/docs/content');
    searcher = module.searchDocs;
  }

  async function runSearch() {
    if (query.trim().length < 2) {
      results = [];
      return;
    }

    await ensureSearcher();
    results = searcher === null ? [] : searcher(query);
  }

  function href(path: string, anchor: string | null) {
    return `${resolve(`/docs/${path}/`)}${anchor ? `#${anchor}` : ''}`;
  }
</script>

<label class="docs-search">
  <span class="docs-search-label">Search</span>
  <input
    type="search"
    placeholder="Search docs"
    autocomplete="off"
    spellcheck="false"
    aria-label="Search documentation"
    bind:value={query}
    onfocus={ensureSearcher}
    oninput={runSearch}
    onkeydown={(event) => {
      if (event.key === 'Escape') {
        query = '';
        results = [];
      }
    }}
  />
</label>

{#if query.trim().length >= 2}
  <div class="docs-search-results" aria-live="polite">
    {#if results.length === 0}
      <p>No matches for “{query}”.</p>
    {:else}
      <ul>
        {#each results as result}
          <li>
            <a href={href(result.path, result.anchor)} onclick={() => onNavigate?.()}>
              <span class="docs-search-section">{result.section}</span>
              <strong>{result.title}</strong>
              <span>
                {result.title === result.pageTitle
                  ? result.context
                  : `${result.pageTitle}: ${result.context}`}
              </span>
            </a>
          </li>
        {/each}
      </ul>
    {/if}
  </div>
{/if}
