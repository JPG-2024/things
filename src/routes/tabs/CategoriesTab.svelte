<script lang="ts">
	import EmptyCard from '@/components/EmptyCard.svelte';
	import EntityTab from '@/components/EntityTab.svelte';
	import ProfileList from '@/components/ProfileList.svelte';
	import CategoryRowList from '@/components/CategoryRowList.svelte';
	import CategoryCard from './components/CategoryCard.svelte';
	import LoadMoreSentinel from '@/components/LoadMoreSentinel.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { goto } from '$app/navigation';
	import { urlRouter } from '@/lib/urlRouter/urlRouter';
	import type { ArticleRecord, CategoryWithArticles } from '@/stores/webStore';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';

	const categoryItemTransition = tabAnimationStore.transitionFor('categories');

	$effect(() => {
		const onlyArticlesAfter = viewState.onlyArticlesAfter;
		const card = viewState.cardLayout.categories;
		const categoryIds = articleFilters.ids('categories');
		void articleCacheStore.fetchCategoriesWithArticles({
			// Explicit ids: the store fetches one page per chosen category and
			// stops catalog paging. Empty list = full catalog as before.
			categoryIds,
			card,
			createdAtFrom: new Date(onlyArticlesAfter).getTime()
		});
	});

	function handleArticleClick(article: ArticleRecord) {
		if (!article.url) return;
		urlRouter(article.url);
		goto(`/youtube/${encodeURIComponent(article.url)}`);
	}

	function handleArticleHoverEnter(article: ArticleRecord) {
		viewState.hoveredArticleUrl = article.url ?? null;
		viewState.hoveredPictureSrc = article.thumbnailSrc ?? null;
	}

	function handleArticleHoverLeave() {
		viewState.hoveredArticleUrl = null;
	}

	function handleCategoryClick(category: CategoryWithArticles) {
		goto(`/category/${category.categoryId}?name=${encodeURIComponent(category.categoryName)}`);
	}

	// Ordering (most recent article first) and the "has articles" filter are
	// applied server-side so catalog paging stays consistent.
	const visibleCategories = $derived(articleCacheStore.categoriesWithArticles);
</script>

<EntityTab bind:layout={viewState.categoriesListLayout}>
	{#if viewState.categoriesListLayout === 'row'}
		<div class="entity-tab__row-content">
			<CategoryRowList
				items={visibleCategories}
				itemTransition={categoryItemTransition}
				onCategoryClick={handleCategoryClick}
				hasMore={articleCacheStore.hasMoreCategories}
				loading={articleCacheStore.loadingCategories}
				onLoadMore={() => articleCacheStore.loadMoreCategories()}
			/>
		</div>
		{#if articleCacheStore.hasMoreCategories && visibleCategories.length > 0}
			<LoadMoreSentinel
				onLoadMore={() => articleCacheStore.loadMoreCategories()}
				disabled={articleCacheStore.loadingCategories}
			/>
		{/if}
	{:else}
		<ProfileList
			items={visibleCategories}
			itemTransition={categoryItemTransition}
			key={(category) => category.categoryId}
		>
			{#snippet row(category)}
				<CategoryCard
					{category}
					onCategoryClick={handleCategoryClick}
					onArticleClick={handleArticleClick}
					onArticleHoverEnter={handleArticleHoverEnter}
					onArticleHoverLeave={handleArticleHoverLeave}
				/>
			{/snippet}
			{#snippet sentinel()}
				{#if articleCacheStore.hasMoreCategories && visibleCategories.length > 0}
					<LoadMoreSentinel
						onLoadMore={() => articleCacheStore.loadMoreCategories()}
						disabled={articleCacheStore.loadingCategories}
					/>
				{/if}
			{/snippet}
		</ProfileList>
	{/if}
	{#if visibleCategories.length === 0}
		<EmptyCard message="No categories" loading={articleCacheStore.loadingCategories} fillHeight />
	{/if}
</EntityTab>

<style>
	.entity-tab__row-content {
		min-width: 0;
		max-width: min(var(--article-list-max-width, 80rem), 100%);
		margin-inline: auto;
	}
</style>
