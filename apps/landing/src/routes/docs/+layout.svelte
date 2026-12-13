<script lang="ts">
  import type { Snippet } from 'svelte';
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';
  import { page } from '$app/stores';
  import GitHubLink from '$lib/components/GitHubLink.svelte';
  import NoticeBar from '$lib/components/NoticeBar.svelte';
  import ThemeToggle from '$lib/components/ThemeToggle.svelte';
  import DocsSearch from '$lib/docs/DocsSearch.svelte';
  import DocsPageIcon from '$lib/docs/DocsPageIcon.svelte';
  import SectionIcon from '$lib/docs/SectionIcon.svelte';
  import { pageHeadingIcon } from '$lib/docs/icons';
  import { docsSections } from '$lib/docs/nav';
  import type { DocsPage } from '$lib/docs/nav';

  let { children }: { children: Snippet } = $props();

  let open = $state(false);
  let mobile = $state(false);
  let sidebar: HTMLElement | undefined = $state();
  let menuButton: HTMLButtonElement | undefined = $state();
  let manualOpen = $state<Record<string, boolean>>({});

  const docsPath = $derived.by(() => {
    const marker = '/docs/';
    const at = $page.url.pathname.indexOf(marker);
    if (at === -1) return '';
    return $page.url.pathname.slice(at + marker.length).replace(/\/+$/, '');
  });

  const activeAncestors = $derived.by(() => {
    const ancestors = new Set<string>();
    const segments = docsPath.split('/').filter(Boolean);
    for (let index = 1; index < segments.length; index++) {
      ancestors.add(segments.slice(0, index).join('/'));
    }
    return ancestors;
  });

  const activeSection = $derived(docsPath.split('/')[0] ?? '');

  function navId(path: string) {
    return `docs-nav-${path.replace(/\//g, '-')}`;
  }

  function isOpen(path: string) {
    return manualOpen[path] ?? activeAncestors.has(path);
  }

  function toggle(path: string) {
    manualOpen = { ...manualOpen, [path]: !isOpen(path) };
  }

  function close() {
    open = false;
  }

  function closeAndFocus() {
    open = false;
    menuButton?.focus();
  }

  function toggleMenu() {
    open = !open;

    if (open) {
      queueMicrotask(() => sidebar?.focus());
    } else {
      menuButton?.focus();
    }
  }

  onMount(() => {
    const media = window.matchMedia('(max-width: 899px)');
    const syncMobile = () => {
      mobile = media.matches;
      if (!mobile) open = false;
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && open) {
        closeAndFocus();
        return;
      }

      if (event.key === 'Tab' && mobile && open) {
        const focusable = [
          ...(sidebar?.querySelectorAll<HTMLElement>(
            'a[href], button:not([disabled]), input, [tabindex]:not([tabindex="-1"])'
          ) ?? [])
        ];
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) return;

        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
    };

    syncMobile();
    media.addEventListener('change', syncMobile);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      media.removeEventListener('change', syncMobile);
      window.removeEventListener('keydown', onKeyDown);
    };
  });
</script>

{#snippet navItems(pages: ReadonlyArray<DocsPage>, depth: number)}
  <ul class="docs-nav-list" class:nested={depth > 0}>
    {#each pages as item}
      {@const brand = pageHeadingIcon(item.path)}
      <li class="docs-nav-item">
        <div class="docs-nav-row">
          <a
            href={resolve(`/docs/${item.path}/`)}
            aria-current={item.path === docsPath ? 'page' : undefined}
            class:active-section={depth === 0 && item.path === activeSection}
            onclick={close}
          >
            {#if depth === 0}
              <SectionIcon path={item.path} />
            {:else if brand}
              <DocsPageIcon name={brand} variant="nav" />
            {/if}
            {item.title}
          </a>
          {#if item.children}
            <button
              class="docs-nav-toggle"
              type="button"
              aria-expanded={isOpen(item.path)}
              aria-controls={navId(item.path)}
              aria-label={`Toggle ${item.title} section`}
              onclick={() => toggle(item.path)}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="m6 4 4 4-4 4" />
              </svg>
            </button>
          {/if}
        </div>
        {#if item.children}
          <div id={navId(item.path)} class="docs-nav-child" hidden={!isOpen(item.path)}>
            {@render navItems(item.children, depth + 1)}
          </div>
        {/if}
      </li>
    {/each}
  </ul>
{/snippet}

<svelte:head>
  <meta name="color-scheme" content="light dark" />
</svelte:head>

<a class="docs-skip" href="#content">Skip to content</a>

<NoticeBar />

<div class="docs-shell" class:drawer-open={open}>
  <header class="docs-header">
    <div class="docs-header-inner">
      <a class="docs-wordmark" href={resolve('/')} onclick={close}>
        mira <span>/ docs</span>
      </a>

      <div class="docs-header-actions">
        <a class="docs-index-link" href={resolve('/docs/')} onclick={close}>Docs index</a>
        <span class="docs-alpha">Early pre-alpha</span>
        <GitHubLink />
        <ThemeToggle />
        <button
          class="docs-menu"
          type="button"
          bind:this={menuButton}
          aria-label={open ? 'Close docs menu' : 'Open docs menu'}
          aria-expanded={open}
          aria-controls="docs-sidebar"
          onclick={toggleMenu}
        >
          <span></span>
          <span></span>
        </button>
      </div>
    </div>
  </header>

  <div class="docs-layout">
    {#if open}
      <button
        class="docs-backdrop"
        type="button"
        aria-label="Close docs menu"
        onclick={closeAndFocus}
      ></button>
    {/if}

    <aside
      id="docs-sidebar"
      class="docs-sidebar"
      class:open
      bind:this={sidebar}
      inert={mobile && !open}
      tabindex="-1"
      aria-label="Documentation"
    >
      <div class="docs-drawer-head">
        <span class="docs-drawer-wordmark">mira <span>/ docs</span></span>
        <button
          class="docs-drawer-close"
          type="button"
          aria-label="Close docs menu"
          onclick={closeAndFocus}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 3l10 10M13 3L3 13" />
          </svg>
        </button>
      </div>

      <div class="docs-drawer-body">
        <a class="docs-drawer-index" href={resolve('/docs/')} onclick={close}>Docs index</a>
        <DocsSearch onNavigate={close} />
        <nav aria-label="Documentation">
          {@render navItems(docsSections, 0)}
        </nav>
      </div>
    </aside>

    <main id="content" class="docs-main" tabindex="-1">
      {@render children()}
    </main>
  </div>
</div>
