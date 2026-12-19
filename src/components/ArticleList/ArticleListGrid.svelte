<script lang="ts">
	import type { ProfileStackCell, RenderedCell } from '@/lib/utils/articleGridCells';
	import type { ArticleRecord } from '@/stores/webStore';
	import type { RawSearchMatch } from '@/stores/viewStore.svelte';
	import type { ItemTransition } from '@/lib/utils/itemTransitions';
	import ArticleListCell from './ArticleListCell.svelte';

	/** Matches the 320x180 (mqdefault) thumbnail the runner downloads. */
	const GRID_THUMB = { width: 180, height: 101 } as const;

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

<div class="article-list__grid" style="--grid-item-width: {GRID_THUMB.width}px">
	{#each cells as cell (cell.key)}
		<div class="article-list__item" in:cellTransition out:cellTransition>
			<ArticleListCell
				{cell}
				layoutKey="grid"
				contentMode="thumbnail"
				{matchOf}
				thumbnailWidth={GRID_THUMB.width}
				thumbnailHeight={GRID_THUMB.height}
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
	.article-list__grid {
		display: flex;
		flex-direction: row;
		flex-wrap: wrap;
		justify-content: center;
		row-gap: 2.2rem;
		column-gap: 3rem;
		padding: 2rem;
	}

	.article-list__item {
		flex: 0 0 var(--grid-item-width);
		min-width: 0;
	}
</style>
