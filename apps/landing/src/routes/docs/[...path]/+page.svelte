<script lang="ts">
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import DocsPageIcon from '$lib/docs/DocsPageIcon.svelte';

  let { data } = $props();

  let activeId = $state('');

  const tocHeadings = $derived(
    data.headings.filter(
      (heading) => heading.text !== 'Continue' && heading.text !== 'Next' && heading.text !== 'At a glance'
    )
  );
  const showToc = $derived(tocHeadings.filter((heading) => heading.level === 2).length >= 4);
  const showPager = $derived(data.page.kind === 'reference' || data.page.kind === 'generated');

  onMount(() => {
    const headings = [
      ...document.querySelectorAll<HTMLElement>('.prose h2[id], .prose h3[id]')
    ];
    if (headings.length === 0) return;

    const setActive = () => {
      let current = headings[0]?.id ?? '';
      for (const heading of headings) {
        if (heading.getBoundingClientRect().top <= 120) current = heading.id;
      }
      activeId = current;
    };

    setActive();
    window.addEventListener('scroll', setActive, { passive: true });
    return () => window.removeEventListener('scroll', setActive);
  });
</script>

<svelte:head>
  <title>{data.page.title} | Mira docs</title>
  <meta name="description" content={data.page.summary} />
</svelte:head>

<div class="docs-article-layout">
  <article class="docs-article">
    {#if data.breadcrumbs.length > 0}
      <nav class="docs-breadcrumb" aria-label="Breadcrumb">
        <ol>
          <li><a href={resolve('/docs/')}>Docs</a></li>
          {#each data.breadcrumbs as crumb}
            <li><a href={resolve(`/docs/${crumb.path}/`)}>{crumb.title}</a></li>
          {/each}
          <li aria-current="page">{data.page.title}</li>
        </ol>
      </nav>
    {/if}

    <div class="docs-title">
      {#if data.icon}
        <DocsPageIcon name={data.icon} />
      {/if}
      <h1>{data.page.title}</h1>
    </div>
    <p class="docs-summary">{data.page.summary}</p>

    {#if showToc}
      <details class="docs-toc-mobile">
        <summary>On this page</summary>
        <ul>
          {#each tocHeadings as heading}
            <li class:depth-3={heading.level === 3}>
              <a
                href={`#${heading.id}`}
                aria-current={activeId === heading.id ? 'location' : undefined}
              >
                {heading.text}
              </a>
            </li>
          {/each}
        </ul>
      </details>
    {/if}

    <div class="prose">{@html data.html}</div>

    {#if showPager}
      <nav class="docs-pager" aria-label="Docs pages">
        {#if data.prev}
          <a href={resolve(`/docs/${data.prev.path}/`)}>
            <span>Previous page</span>
            {data.prev.title}
          </a>
        {/if}
        {#if data.next}
          <a href={resolve(`/docs/${data.next.path}/`)}>
            <span>Next page</span>
            {data.next.title}
          </a>
        {/if}
      </nav>
    {/if}
  </article>

  {#if showToc}
    <aside class="docs-toc" aria-label="On this page">
      <p class="docs-toc-title">On this page</p>
      <ul>
        {#each tocHeadings as heading}
          <li class:depth-3={heading.level === 3}>
            <a
              href={`#${heading.id}`}
              aria-current={activeId === heading.id ? 'location' : undefined}
            >
              {heading.text}
            </a>
          </li>
        {/each}
      </ul>
    </aside>
  {/if}
</div>
