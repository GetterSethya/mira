<script lang="ts">
  import { resolve } from '$app/paths';
  import { docsSections } from '$lib/docs/nav';
</script>

<svelte:head>
  <title>Mira docs</title>
  <meta
    name="description"
    content="Install Mira, start a server from one file, shape data, decide access, and call the API from TypeScript."
  />
</svelte:head>

<div class="docs-index">
  <h1>Mira documentation</h1>
  <p class="docs-lede">
    Start with the install path, then shape data, decide access, and call the API. Mira runs on
    Node or Bun 1.3.14+. Every page is checked against the package contracts and the source it
    documents. The API reference is generated from the same source with TypeDoc.
  </p>

  <a class="docs-start" href={resolve('/docs/getting-started/')}>Start with Getting started</a>

  {#each docsSections as section}
    <section>
      <h2>
        <a href={resolve(`/docs/${section.path}/`)}>{section.title}</a>
      </h2>
      <p class="docs-section-summary">{section.summary}</p>

      {#if section.children}
        <ul class="docs-index-links">
          {#each section.children as child}
            <li>
              <a class="docs-index-page" href={resolve(`/docs/${child.path}/`)}>
                <strong>{child.title}</strong>
                <span>{child.summary}</span>
              </a>
              {#if child.children}
                <ul class="docs-index-sublinks">
                  {#each child.children as grandchild}
                    <li>
                      <a href={resolve(`/docs/${grandchild.path}/`)}>{grandchild.title}</a>
                    </li>
                  {/each}
                </ul>
              {/if}
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/each}
</div>
