<script lang="ts">
	import { onDestroy } from 'svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import EmptyCard from '@/components/EmptyCard.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
	import { isRawArticleUrl } from '@/lib/utils/rawArticles';

	// Clone of ArticlesTab pinned to pasted raw-text articles: same facets,
	// favorites and search branch, only the list query adds `onlyRawText`.
	// No `PendingCaptures` skeletons here — a paste runs in full mode and
	// navigates to its reading view, so it is never a background capture.
	const searchResults = $derived(viewState.rawSearchResults);

	// Created once so the transition function identity stays stable across renders.
	const articleItemTransition = tabAnimationStore.transitionFor('raw');

	// The raw scan covers every stored body, so its matches are narrowed to the
	// pastes first, then post-filtered exactly like ArticlesTab does (category
	// membership is not on search rows; a paste belongs to no channel, so a
	// profile facet correctly empties this tab).
	const filteredSearchResults = $derived.by(() => {
		const results = (searchResults ?? []).filter((result) => isRawArticleUrl(result.article.url));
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

	// ArticleList works on ArticleRecord[]; the match lookup is by article
	// identity so results are displayed even when `url` is missing.
	const searchMatches = $derived(
		new Map(filteredSearchResults.map((result) => [result.article, result.match]))
	);

	const filtersActive = $derived(articleFilters.hasActive);

	// Two independent empty states, as in ArticlesTab: a committed raw search
	// with no paste matched, and active facets that returned nothing.
	const noSearchResults = $derived(
		viewState.rawSearchResults !== null &&
			!viewState.rawSearchLoading &&
			filteredSearchResults.length === 0
	);
	const noFilterResults = $derived(
		filtersActive &&
			articleCacheStore.rawArticles.length === 0 &&
			!articleCacheStore.loadingRawArticles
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
		void articleCacheStore.fetchRawArticles({
			categoryIds: articleFilters.ids('categories'),
			profileIds: articleFilters.ids('profiles'),
			domainIds: articleFilters.ids('domains'),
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
			emptyMessage="No raw matches found"
			contextLabel="raw search"
		/>
	{:else if noFilterResults}
		<EmptyCard
			message="0 results for active filters — clear"
			onclick={() => articleFilters.clear()}
			fillHeight
		/>
	{:else}
		<ArticleList
			items={articleCacheStore.rawArticles}
			itemTransition={articleItemTransition}
			contextLabel="raw articles"
			loading={articleCacheStore.loadingRawArticles}
			hasMore={articleCacheStore.hasMoreRawArticles}
			onLoadMore={() => articleCacheStore.loadMoreRawArticles()}
			emptyMessage="No raw articles"
		/>
	{/if}
</div>
