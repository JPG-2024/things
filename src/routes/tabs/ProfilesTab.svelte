<script lang="ts">
	import EmptyCard from '@/components/EmptyCard.svelte';
	import EntityTab from '@/components/EntityTab.svelte';
	import ProfileList from '@/components/ProfileList.svelte';
	import ProfileRowList from '@/components/ProfileRowList.svelte';
	import ProfileWidget from '@/components/ProfileWidget.svelte';
	import LoadMoreSentinel from '@/components/LoadMoreSentinel.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';

	const profileItemTransition = tabAnimationStore.transitionFor('profiles');

	const visibleProfiles = $derived.by(() => {
		const ids = articleFilters.ids('profiles');
		if (ids.length === 0) return articleCacheStore.profilesWithArticles;
		// Narrowing is client-side over the loaded pages; entities beyond the
		// loaded pages appear once their page loads.
		return articleCacheStore.profilesWithArticles.filter((profile) => ids.includes(profile.id));
	});

	$effect(() => {
		void articleCacheStore.fetchProfilesWithArticles({
			card: viewState.cardLayout.profiles,
			categoryIds: articleFilters.ids('categories')
		});
	});
</script>

<EntityTab bind:layout={viewState.profilesListLayout}>
	{#if viewState.profilesListLayout === 'row'}
		<div class="entity-tab__row-content">
			<ProfileRowList
				items={visibleProfiles}
				itemTransition={profileItemTransition}
				hasMore={articleCacheStore.hasMoreProfiles}
				loading={articleCacheStore.loadingProfiles}
				onLoadMore={() => articleCacheStore.loadMoreProfiles()}
			/>
		</div>
	{:else}
		<ProfileList items={visibleProfiles} itemTransition={profileItemTransition} key={(p) => p.id}>
			{#snippet row(profile)}
				<ProfileWidget
					profileWithArticles={profile}
					showTitle={false}
					collapsed={viewState.collapseProfiles}
				/>
			{/snippet}
		</ProfileList>
	{/if}
	{#if visibleProfiles.length === 0}
		<EmptyCard message="404" loading={articleCacheStore.loadingProfiles} fillHeight />
	{/if}
	{#if articleCacheStore.hasMoreProfiles && articleFilters.ids('profiles').length === 0}
		<LoadMoreSentinel
			onLoadMore={() => articleCacheStore.loadMoreProfiles()}
			disabled={articleCacheStore.loadingProfiles}
		/>
	{/if}
</EntityTab>

<style>
	.entity-tab__row-content {
		min-width: 0;
		max-width: min(var(--article-list-max-width, 80rem), 100%);
		margin-inline: auto;
	}
</style>
