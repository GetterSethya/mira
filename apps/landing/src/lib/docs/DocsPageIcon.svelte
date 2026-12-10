<script lang="ts">
  import {
    SiBun,
    SiGooglechrome,
    SiMariadb,
    SiMysql,
    SiNodedotjs,
    SiPostgresql,
    SiReadme,
    SiSqlite,
    SiTurso,
    type SiComponentType
  } from '@icons-pack/svelte-simple-icons';

  import { brandGlyphColor, brandTileColor, type BrandName } from './icons.ts';
  import PgliteIcon from './PgliteIcon.svelte';

  let { name, variant = 'heading' }: { name: BrandName; variant?: 'heading' | 'nav' } = $props();

  const icons: Record<BrandName, SiComponentType> = {
    bun: SiBun,
    node: SiNodedotjs,
    chrome: SiGooglechrome,
    sqlite: SiSqlite,
    turso: SiTurso,
    postgres: SiPostgresql,
    pglite: PgliteIcon,
    mysql: SiMysql,
    mariadb: SiMariadb,
    readme: SiReadme
  };

  const Icon = $derived(icons[name]);
</script>

{#if variant === 'nav'}
  <span class="docs-nav-brand" aria-hidden="true">
    <Icon size={16} color="currentColor" />
  </span>
{:else}
  <span
    class="docs-title-icon"
    style={`--brand-tile:#${brandTileColor(name)};--brand-glyph:#${brandGlyphColor(name)}`}
    aria-hidden="true"
  >
    <Icon size={24} color={`#${brandGlyphColor(name)}`} />
  </span>
{/if}
