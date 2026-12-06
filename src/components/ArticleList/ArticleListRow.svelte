<script lang="ts">
	import type { ProfileStackCell, RenderedCell } from '@/lib/utils/articleGridCells';
	import type { ArticleRecord } from '@/stores/webStore';
	import type { RawSearchMatch } from '@/stores/viewStore.svelte';
	import type { ItemTransition } from '@/lib/utils/itemTransitions';
	import ArticleListCell from './ArticleListCell.svelte';

	const ROW_HEIGHT = 60;
	const ROW_THUMB_WIDTH = 180;

	interface Props {
		cells: RenderedCell[];
		cellTransition: ItemTransition;
		matchOf?: (article: ArticleRecord) => RawSearchMatch | null;
		onClick: (article: ArticleRecord) => void;
		onHoverEnter: (article: ArticleRecord) => void;
		onHoverLeave: () => void;
		onToggleFavorite: (article: ArticleRecord) => void;
		onStackClick: (cell: ProfileStackCell) => void;
	}

	let {
		cells,
		cellTransition,
		matchOf = undefined,
		onClick,
		onHoverEnter,
		onHoverLeave,
		onToggleFavorite,
		onStackClick
	}: Props = $props();
</script>

<div
	class="article-list__row"
	style="--article-row-height: {ROW_HEIGHT}px; --row-thumb-width: {ROW_THUMB_WIDTH}px"
>
	{#each cells as cell (cell.key)}
		<div class="article-list__item" in:cellTransition out:cellTransition>
			<ArticleListCell
				{cell}
				layoutKey="row"
				contentMode="both"
				{matchOf}
				{onClick}
				{onHoverEnter}
				{onHoverLeave}
				{onToggleFavorite}
				{onStackClick}
			/>
		</div>
	{/each}
</div>

<style>
	.article-list__row {
		display: flex;
		flex-direction: column;
		row-gap: 1rem;
		padding: 2rem 4rem;
	}

	.article-list__item {
		min-width: 0;
		height: var(--article-row-height);
	}
</style>
