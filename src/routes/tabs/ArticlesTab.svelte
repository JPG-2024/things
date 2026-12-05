<script lang="ts">
	import { onDestroy } from 'svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import EmptyCard from '@/components/EmptyCard.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
	import { PendingCaptures } from '@/stores/pendingCaptures.svelte';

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

	const pending = new PendingCaptures();
	$effect(() => {
		pending.sync([...articleCacheStore.articlesWithoutProfile, ...searchArticles]);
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
	// and active facets that returned no articles. The first keeps its own
	// "No matches found" markup; the second shows the clear-filters pill.
	const noSearchResults = $derived(
		viewState.rawSearchResults !== null &&
			!viewState.rawSearchLoading &&
			filteredSearchResults.length === 0
	);
	const noFilterResults = $derived(
		filtersActive &&
			articleCacheStore.articlesWithoutProfile.length === 0 &&
			!articleCacheStore.loadingArticles
	);
	const noResults = $derived(noSearchResults || noFilterResults);

	// Publish the empty state so the header can auto-close the filters strip.
	$effect(() => {
		viewState.dashboardNoResults = noResults;
	});

	onDestroy(() => {
		viewState.dashboardNoResults = false;
	});

	$effect(() => {
		const onlyRaw = viewState.showOnlyRawArticles;
		const showOnlyImported = viewState.showOnlyImportedArticles;
		void articleCacheStore.fetchArticlesWithoutProfile({
			onlyWithoutProfile: onlyRaw,
			profileIds: articleFilters.ids('profiles'),
			domainIds: articleFilters.ids('domains'),
			categoryIds: articleFilters.ids('categories'),
			mode: showOnlyImported ? 'metadata' : undefined,
			// Read here (not inside the store) so the effect re-runs on toggle.
			favorite: viewState.onlyFavorites ? true : undefined
		});
	});
</script>

<div class="article-tab__container">
	{#if searchResults !== null}
		<ArticleList
			items={searchArticles}
			presetOverride="row"
			itemTransition={articleItemTransition}
			matchOf={(article) => searchMatches.get(article) ?? null}
			emptyMessage="No matches found"
			{placeholderUrls}
		/>
	{:else if noFilterResults}
		<EmptyCard
			message="0 results for active filters — clear"
			onclick={() => articleFilters.clear()}
			fillHeight
		/>
	{:else}
		<ArticleList
			items={articleCacheStore.articlesWithoutProfile}
			groupable
			itemTransition={articleItemTransition}
			loading={articleCacheStore.loadingArticles}
			hasMore={articleCacheStore.hasMoreArticles}
			onLoadMore={() => articleCacheStore.loadMoreArticles()}
			{placeholderUrls}
		/>
	{/if}
</div>

<style>
	.article-tab__container {
	}
</style>
