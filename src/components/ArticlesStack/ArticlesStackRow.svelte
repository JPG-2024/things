<script lang="ts">
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import ArticlesStackPile from './ArticlesStackPile.svelte';

	interface Props {
		cell: ProfileStackCell;
		maxThumbs?: number;
	}

	let { cell, maxThumbs = undefined }: Props = $props();
</script>

<div class="articles-stack__row-thumb">
	<ArticlesStackPile {cell} variant="row" {maxThumbs} />
</div>
<div class="articles-stack__row-text">
	<div class="articles-stack__row-title">{cell.preview[0]?.title ?? ''}</div>
</div>

<style>
	/* Row thumb box: the same fixed column and height as every other row cell.
	 * The box clips the pile's fan; its geometry lives in ArticlesStackPile's
	 * `.row` selectors. */
	.articles-stack__row-thumb {
		position: relative;
		flex: 0 0 auto;
		width: var(--row-thumb-width, 100px);
		height: var(--article-row-height, 60px);
		overflow: hidden;
		border-radius: var(--radius-md);
	}

	.articles-stack__row-text {
		flex: 1;
		min-width: 0;
		max-height: var(--article-row-height, 60px);
		overflow: hidden;
	}

	.articles-stack__row-title {
		font-size: var(--font-size-article-title);
		overflow: hidden;
		text-align: left;
		text-wrap: wrap;
		padding: 0 1rem;
	}
</style>
