<script lang="ts">
  import { brandData } from './brand-data.ts';

  let { size = 24, color = 'currentColor' }: { size?: number; color?: string } = $props();
</script>

<svg
  xmlns="http://www.w3.org/2000/svg"
  width={size}
  height={size}
  viewBox={brandData.pglite.viewBox}
  fill={color}
  aria-hidden="true"
>
  <path d={brandData.pglite.path} />
</svg>
