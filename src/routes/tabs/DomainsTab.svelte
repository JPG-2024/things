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

	const domainItemTransition = tabAnimationStore.transitionFor('domains');

	const visibleDomains = $derived.by(() => {
		const ids = articleFilters.ids('domains');
		if (ids.length === 0) return articleCacheStore.domainsWithArticles;
		// Narrowing is client-side over the loaded pages; entities beyond the
		// loaded pages appear once their page loads.
		return articleCacheStore.domainsWithArticles.filter((domain) => ids.includes(domain.id));
	});

	$effect(() => {
		void articleCacheStore.fetchDomainsWithArticles({
			card: viewState.cardLayout.domains,
			categoryIds: articleFilters.ids('categories')
		});
	});
</script>

<EntityTab bind:layout={viewState.domainsListLayout}>
	{#if viewState.domainsListLayout === 'row'}
		<div class="entity-tab__row-content">
			<ProfileRowList
				items={visibleDomains}
				itemTransition={domainItemTransition}
				hasMore={articleCacheStore.hasMoreDomains}
				loading={articleCacheStore.loadingDomains}
				onLoadMore={() => articleCacheStore.loadMoreDomains()}
			/>
		</div>
		{#if articleCacheStore.hasMoreDomains && articleFilters.ids('domains').length === 0}
			<LoadMoreSentinel
				onLoadMore={() => articleCacheStore.loadMoreDomains()}
				disabled={articleCacheStore.loadingDomains}
			/>
		{/if}
	{:else}
		<ProfileList items={visibleDomains} itemTransition={domainItemTransition} key={(d) => d.id}>
			{#snippet row(domain)}
				<ProfileWidget
					profileWithArticles={domain}
					showTitle={false}
					collapsed={viewState.collapseProfiles}
				/>
			{/snippet}
			{#snippet sentinel()}
				{#if articleCacheStore.hasMoreDomains && articleFilters.ids('domains').length === 0}
					<LoadMoreSentinel
						onLoadMore={() => articleCacheStore.loadMoreDomains()}
						disabled={articleCacheStore.loadingDomains}
					/>
				{/if}
			{/snippet}
		</ProfileList>
	{/if}
	{#if visibleDomains.length === 0}
		<EmptyCard message="No domains" loading={articleCacheStore.loadingDomains} fillHeight />
	{/if}
</EntityTab>

<style>
	.entity-tab__row-content {
		min-width: 0;
		max-width: min(var(--article-list-max-width, 80rem), 100%);
		margin-inline: auto;
	}
</style>
