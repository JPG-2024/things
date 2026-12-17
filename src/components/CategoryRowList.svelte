<script lang="ts">
	import CategoryItem from '@/components/CategoryItem.svelte';
	import ArticlesStackRow from '@/components/ArticlesStack/ArticlesStackRow.svelte';
	import { CATEGORY_STACK_THUMB_COUNT } from '@/constants';
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import type { ItemTransition } from '@/lib/utils/itemTransitions';
	import { createRowListNavigation } from '@/lib/utils/rowListNavigation.svelte';
	import type { CategoryWithArticles } from '@/stores/webStore';
	import { viewState } from '@/stores/viewStore.svelte';

	const ROW_HEIGHT = 60;
	const STACK_THUMB_WIDTH = 180;

	interface Props {
		items: CategoryWithArticles[];
		itemTransition: ItemTransition;
		onCategoryClick: (category: CategoryWithArticles) => void;
		hasMore?: boolean;
		loading?: boolean;
		onLoadMore?: () => void | Promise<void>;
	}

	let {
		items,
		itemTransition,
		onCategoryClick,
		hasMore = false,
		loading = false,
		onLoadMore = undefined
	}: Props = $props();

	// eslint-disable-next-line svelte/prefer-writable-derived
	let renderedItems = $state<CategoryWithArticles[]>([]);

	$effect(() => {
		renderedItems = items;
	});

	let listEl = $state<HTMLDivElement>();

	function stackCellOf(category: CategoryWithArticles): ProfileStackCell {
		const preview = category.articles.slice(0, CATEGORY_STACK_THUMB_COUNT);
		return {
			kind: 'stack',
			key: `category:${category.categoryId}`,
			profileId: category.categoryId,
			preview,
			newestCapturedAt: preview[0]?.createdAt ?? null,
			hasFavorite: preview.some((article) => article.favorite === true)
		};
	}

	const rowNavigation = createRowListNavigation({
		items: () => renderedItems,
		keyOf: (category) => category.categoryId,
		isEnabled: () => !viewState.overlayOpen,
		getContainer: () => listEl,
		onActivate: (category) => onCategoryClick(category),
		hasMore: () => hasMore,
		loading: () => loading,
		onLoadMore: () => onLoadMore?.()
	});
</script>

<div
	class="category-row-list"
	bind:this={listEl}
	style="--article-row-height: {ROW_HEIGHT}px; --row-thumb-width: {STACK_THUMB_WIDTH}px"
>
	{#each renderedItems as category (category.categoryId)}
		<div class="category-row-list__item" in:itemTransition out:itemTransition>
			<div
				class="category-row-list__cell"
				class:active={rowNavigation.activeKey === category.categoryId}
				data-cell-key={category.categoryId}
			>
				<button
					type="button"
					class="category-row-list__button"
					onclick={() => onCategoryClick(category)}
					aria-label={`Open ${category.categoryName}`}
				>
					<span class="category-row-list__name">
						<CategoryItem value={category.categoryName} />
					</span>
					<div class="category-row-list__stack">
						{#if category.articles.length > 0}
							<ArticlesStackRow
								cell={stackCellOf(category)}
								maxThumbs={CATEGORY_STACK_THUMB_COUNT}
							/>
						{:else}
							<span class="category-row-list__empty">No articles</span>
						{/if}
					</div>
				</button>
			</div>
		</div>
	{/each}
</div>

<style>
	.category-row-list {
		display: flex;
		flex-direction: column;
		row-gap: 1rem;
		padding: 2rem 4rem;
		width: 100%;
		box-sizing: border-box;
	}

	.category-row-list__item {
		min-width: 0;
		height: var(--article-row-height);
	}

	.category-row-list__cell {
		position: relative;
		min-width: 0;
		height: 100%;
		transition: transform 60ms ease-out;
	}

	.category-row-list__cell.active {
		background: var(--article-selected-gradient);
		color: white;
	}

	.category-row-list__button {
		all: unset;
		box-sizing: border-box;
		display: flex;
		align-items: center;
		gap: 1rem;
		width: 100%;
		height: 100%;
		min-width: 0;
		cursor: pointer;
		color: inherit;
	}

	.category-row-list__button:focus-visible {
		outline: 2px solid var(--primary-color);
		outline-offset: 2px;
	}

	.category-row-list__name {
		flex: 0 0 clamp(100px, 18%, 220px);
		min-width: 0;
		overflow: hidden;
		font-size: var(--font-size-article-title);
		font-weight: bold;
		line-height: 1.4;
		text-align: left;
		white-space: nowrap;
		text-overflow: ellipsis;
	}

	.category-row-list__name :global(.category-item) {
		display: block;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.category-row-list__stack {
		flex: 1;
		display: flex;
		align-items: center;
		gap: 0.5rem;
		min-width: 0;
		height: 100%;
		overflow: hidden;
	}

	.category-row-list__empty {
		padding: 0 1rem;
		font-size: var(--font-size-article-title);
		opacity: 0.6;
	}

	@media (prefers-reduced-motion: reduce) {
		.category-row-list__cell {
			transition: none;
		}
	}
</style>
