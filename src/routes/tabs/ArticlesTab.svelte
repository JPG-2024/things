<script lang="ts">
	import { onDestroy } from 'svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
	import { PendingCaptures } from '@/stores/pendingCaptures.svelte';
	import { findMusicCategoryId } from '@/lib/utils/categoryIds';

	const musicCategoryId = $derived(findMusicCategoryId(viewState.categories));

	const searchResults = $derived(viewState.rawSearchResults);

	// Created once so the transition function identity stays stable across renders.
	const articleItemTransition = tabAnimationStore.transitionFor('articles');

	// Raw search results are post-filtered client-side by the profile/domain
	// facets (category membership is not present on search rows) and by the
	// only-favorites toggle, so the "N results" header matches the list.
	const filteredSearchResults = $derived.by(() => {
		const results = searchResults ?? [];
		const onlyFavorites = viewState.onlyFavorites;
		if (!articleFilters.hasActive && !onlyFavorites) return results;
		const profileIds = articleFilters.ids('profiles');
		const domainIds = articleFilters.ids('domains');
		return results.filter(({ article }) => {
			if (onlyFavorites && article.favorite !== true) return false;
			if (!articleFilters.hasActive) return true;
			const profile = (article.profile ?? '').toLowerCase();
			const domain = (article.domain ?? '').toLowerCase();
			const profileOk = profileIds.length === 0 || profileIds.includes(profile);
			const domainOk = domainIds.length === 0 || domainIds.includes(domain);
			return profileOk && domainOk;
		});
	});

	const searchArticles = $derived(filteredSearchResults.map((result) => result.article));

	const rawSearchVisible = $derived(
		viewState.rawSearchResults !== null &&
			!viewState.rawSearchLoading &&
			viewState.unifiedFilterDraft.trim() === viewState.unifiedFilter.trim() &&
			viewState.unifiedFilter.trim() === viewState.rawSearchLastPattern
	);
	const keywordResults = $derived(viewState.keywordSearchResults);
	const keywordSearchVisible = $derived(!rawSearchVisible && keywordResults !== null);
	const keywordArticles = $derived(keywordSearchVisible ? (keywordResults ?? []) : []);

	const pending = new PendingCaptures();
	$effect(() => {
		pending.sync([
			...articleCacheStore.articlesWithoutProfile,
			...searchArticles,
			...keywordArticles
		]);
	});
	// A favorites-only view cannot show a fresh (unfavorited) capture, so a
	// skeleton there would never hand off to a card.
	const placeholderUrls = $derived(viewState.onlyFavorites ? [] : pending.urls);

	// ArticleList works on ArticleRecord[]; the match lookup is by article
	// identity so results are displayed even when `url` is missing.
	const searchMatches = $derived(
		new Map(filteredSearchResults.map((result) => [result.article, result.match]))
	);

	const filtersActive = $derived(articleFilters.hasActive);

	// Two independent empty states: a committed raw search with no matches,
	// and active facets that returned no articles. The second now shares the
	// same "No matches found" copy instead of a separate clear-filters card.
	const noSearchResults = $derived(rawSearchVisible && filteredSearchResults.length === 0);
	const noKeywordResults = $derived(
		keywordSearchVisible && !viewState.keywordSearchLoading && keywordArticles.length === 0
	);
	const noFilterResults = $derived(
		filtersActive &&
			articleCacheStore.articlesWithoutProfile.length === 0 &&
			!articleCacheStore.loadingArticles
	);
	const noResults = $derived(noSearchResults || noKeywordResults || noFilterResults);

	// Publish the empty state so the header can auto-close the filters strip.
	$effect(() => {
		viewState.dashboardNoResults = noResults;
	});

	onDestroy(() => {
		viewState.dashboardNoResults = false;
	});

	$effect(() => {
		const excludedMusicId = musicCategoryId;
		// `onlyWithoutProfile` stays explicit: omitting it would hit the Rust
		// default (profile-less rows only) instead of this tab's whole list.
		void articleCacheStore.fetchArticlesWithoutProfile({
			onlyWithoutProfile: false,
			profileIds: articleFilters.ids('profiles'),
			domainIds: articleFilters.ids('domains'),
			categoryIds: articleFilters.ids('categories'),
			excludeCategoryIds: excludedMusicId ? [excludedMusicId] : undefined,
			// Read here (not inside the store) so the effect re-runs on toggle.
			favorite: viewState.onlyFavorites ? true : undefined
		});
	});
</script>

<div class="article-tab__container">
	{#if rawSearchVisible}
		<ArticleList
			items={searchArticles}
			presetOverride="row"
			itemTransition={articleItemTransition}
			matchOf={(article) => searchMatches.get(article) ?? null}
			emptyMessage="No matches found"
			contextLabel="article search"
			{placeholderUrls}
		/>
	{:else if keywordSearchVisible}
		<ArticleList
			items={keywordArticles}
			presetOverride="row"
			itemTransition={articleItemTransition}
			emptyMessage="No matches found"
			contextLabel="article search"
			{placeholderUrls}
		/>
	{:else if noFilterResults}
		<ArticleList
			items={[]}
			presetOverride="row"
			itemTransition={articleItemTransition}
			emptyMessage="No matches found"
			contextLabel="articles"
		/>
	{:else}
		<ArticleList
			items={articleCacheStore.articlesWithoutProfile}
			groupable
			itemTransition={articleItemTransition}
			contextLabel="articles"
			loading={articleCacheStore.loadingArticles}
			hasMore={articleCacheStore.hasMoreArticles}
			onLoadMore={() => articleCacheStore.loadMoreArticles()}
			{placeholderUrls}
		/>
	{/if}
</div>

<style>
	.article-tab__container {
		display: flex;
		justify-content: center;
		align-items: flex-start;
	}
</style>
