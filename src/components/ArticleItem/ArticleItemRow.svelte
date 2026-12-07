<script lang="ts">
	import type { ArticleRecord } from '@/stores/webStore';
	import type { RawSearchMatch } from '@/stores/viewStore.svelte';
	import ArticleThumbnail from './ArticleThumbnail.svelte';
	import ArticleTitle from './ArticleTitle.svelte';
	import ArticleMatchSnippet from './ArticleMatchSnippet.svelte';

	interface Props {
		article: ArticleRecord;
		showThumbnail: boolean;
		showText: boolean;
		matchSnippet?: RawSearchMatch;
		tooltip?: string | null;
		unread?: boolean;
	}

	let {
		article,
		showThumbnail,
		showText,
		matchSnippet = undefined,
		tooltip = null,
		unread = false
	}: Props = $props();

	// Row sizing comes from the CSS variables ArticleListRow publishes;
	// ArticleThumbnail only paints the box.
</script>

<div class="article-content">
	{#if showThumbnail}
		<ArticleThumbnail
			src={article.thumbnailSrc}
			url={article.url}
			width="var(--row-thumb-width)"
			height="var(--article-row-height)"
			fallbackText={article.title?.trim().charAt(0) ?? ''}
			fallbackVariant="initial"
			{tooltip}
			{unread}
		/>
	{/if}
	{#if showText}
		{#if matchSnippet}
			<ArticleMatchSnippet match={matchSnippet} />
		{:else}
			<div class="article-row-text">
				<ArticleTitle title={article.title} />
			</div>
		{/if}
	{/if}
</div>

<style>
	.article-content {
		display: grid;
		grid-template-columns: var(--row-thumb-width) 1fr;
		align-items: center;
		gap: 0.5rem;
		width: 100%;
		min-width: 0;
		/* Row height is fixed: clip whatever would grow the cell (long titles,
		 * search snippets) instead of pushing the next row down. */
		max-height: var(--article-row-height);
		overflow: hidden;
	}

	.article-content :global(.article-thumbnail-container) {
		opacity: 0.8;
	}

	.article-row-text {
		min-width: 0;
		gap: 0.2rem;
		display: flex;
		flex-direction: column;
		justify-content: center;
		overflow: hidden;
	}

	.article-content :global(.article-title) {
		font-family: var(--font-secondary);
		flex: none;
		font-size: var(--font-size-article-title);
		padding: 0 1rem;
		overflow: hidden;
	}
</style>
