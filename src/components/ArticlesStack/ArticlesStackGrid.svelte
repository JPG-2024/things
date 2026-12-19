<script lang="ts">
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import ArticlesStackPile from './ArticlesStackPile.svelte';

	interface Props {
		cell: ProfileStackCell;
		maxThumbs?: number;
	}

	let { cell, maxThumbs = undefined }: Props = $props();
</script>

<!-- Grid needs no local styles: ArticlesStackPile's `.grid` selectors hold the
     grid geometry (200px pile, 40px fan reserve, 16:9 spacer, 160x90 layers). -->
<ArticlesStackPile {cell} variant="grid" {maxThumbs} />
