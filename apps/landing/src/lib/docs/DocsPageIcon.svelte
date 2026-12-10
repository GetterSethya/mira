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

  import { brandIconColor, brandKeycap, type BrandName } from './icons.ts';

  let { name }: { name: BrandName } = $props();

  const icons: Record<BrandName, SiComponentType> = {
    bun: SiBun,
    node: SiNodedotjs,
    chrome: SiGooglechrome,
    sqlite: SiSqlite,
    turso: SiTurso,
    postgres: SiPostgresql,
    mysql: SiMysql,
    mariadb: SiMariadb,
    readme: SiReadme
  };

  const Icon = $derived(icons[name]);
</script>

<span
  class="docs-title-icon"
  style={`--brand-keycap:#${brandKeycap(name)};--brand-icon:#${brandIconColor(name)}`}
  aria-hidden="true"
>
  <Icon size={24} color={`#${brandIconColor(name)}`} />
</span>
