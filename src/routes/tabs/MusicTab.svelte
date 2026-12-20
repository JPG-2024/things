<script lang="ts">
	import { onDestroy } from 'svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import EmptyCard from '@/components/EmptyCard.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
	import { findMusicCategoryId } from '@/lib/utils/categoryIds';

	// Clone of ArticlesTab pinned to the "music" category: every facet,
	// grouping toggle and the search branch behave the same, the list itself
	// just queries `categoryIds: [musicCategoryId]` (all articles of the
	// category, profile or not). The category facet is deliberately not
	// passed: it would fight the pin. The category is resolved by name
	// (case-insensitive) because ids are generated per workspace.
	const musicCategoryId = $derived(findMusicCategoryId(viewState.categories));
	const noMusicCategoryMessage = 'No "music" category yet';

	const searchResults = $derived(viewState.rawSearchResults);

	// Created once so the transition function identity stays stable across renders.
	const articleItemTransition = tabAnimationStore.transitionFor('music');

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

	// ArticleList works on ArticleRecord[]; the match lookup is by article
	// identity so results are displayed even when `url` is missing.
	const searchMatches = $derived(
		new Map(filteredSearchResults.map((result) => [result.article, result.match]))
	);

	const filtersActive = $derived(articleFilters.hasActive);

	// Mirror of ArticlesTab's empty states, scoped to the music list.
	const noSearchResults = $derived(
		viewState.rawSearchResults !== null &&
			!viewState.rawSearchLoading &&
			filteredSearchResults.length === 0
	);
	const noFilterResults = $derived(
		filtersActive && articleCacheStore.musicArticles.length === 0 && !articleCacheStore.loadingMusic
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
		const categoryId = musicCategoryId;
		if (!categoryId) return;
		void articleCacheStore.fetchMusic({
			categoryId,
			// Explicit: omitting it would hit the Rust default (profile-less
			// rows only) and hide the music of every channel.
			onlyWithoutProfile: false,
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
			emptyMessage="No matches found"
			contextLabel="music search"
		/>
	{:else if musicCategoryId === null}
		<EmptyCard message={noMusicCategoryMessage} fillHeight />
	{:else if noFilterResults}
		<EmptyCard
			message="0 results for active filters — clear"
			onclick={() => articleFilters.clear()}
			fillHeight
		/>
	{:else}
		<ArticleList
			items={articleCacheStore.musicArticles}
			groupable
			itemTransition={articleItemTransition}
			contextLabel="music"
			loading={articleCacheStore.loadingMusic}
			hasMore={articleCacheStore.hasMoreMusic}
			onLoadMore={() => articleCacheStore.loadMoreMusic()}
			emptyMessage="No music articles"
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
