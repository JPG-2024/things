<script lang="ts">
	import type { RenderedCell } from '@/lib/utils/articleGridCells';
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import type { ArticleRecord } from '@/stores/webStore';
	import type { ArticleContentMode, LayoutKey, RawSearchMatch } from '@/stores/viewStore.svelte';
	import { selectedArticlesStore } from '@/stores/selectedArticlesStore.svelte';
	import ArticleItem from '@/components/ArticleItem/ArticleItem.svelte';
	import ArticlePlaceholder from '@/components/ArticleItem/ArticlePlaceholder.svelte';
	import ArticlesStack from '@/components/ArticlesStack/ArticlesStack.svelte';

	interface Props {
		cell: RenderedCell;
		layoutKey: LayoutKey;
		contentMode: ArticleContentMode;
		matchOf?: (article: ArticleRecord) => RawSearchMatch | null;
		thumbnailWidth?: number;
		thumbnailHeight?: number;
		onClick: (article: ArticleRecord) => void;
		onHoverEnter: (article: ArticleRecord) => void;
		onHoverLeave: () => void;
		onToggleFavorite: (article: ArticleRecord) => void;
		onStackClick: (cell: ProfileStackCell) => void;
	}

	let {
		cell,
		layoutKey,
		contentMode,
		matchOf = undefined,
		thumbnailWidth = undefined,
		thumbnailHeight = undefined,
		onClick,
		onHoverEnter,
		onHoverLeave,
		onToggleFavorite,
		onStackClick
	}: Props = $props();
</script>

{#if cell.kind === 'placeholder'}
	<ArticlePlaceholder {layoutKey} thumbWidth={thumbnailWidth} thumbHeight={thumbnailHeight} />
{:else if cell.kind === 'stack'}
	<ArticlesStack {cell} {layoutKey} onClick={onStackClick} />
{:else}
	<ArticleItem
		article={cell.article}
		{layoutKey}
		{contentMode}
		thumbnailOnly={layoutKey === 'grid'}
		{thumbnailWidth}
		{thumbnailHeight}
		tooltip={layoutKey === 'grid' ? (cell.article.title ?? null) : null}
		unread={!cell.article.viewed}
		selected={selectedArticlesStore.selectedUrls.has(cell.article.url ?? '')}
		matchSnippet={matchOf?.(cell.article) ?? undefined}
		showFavorite
		showProfileThumb
		favorite={cell.article.favorite === true}
		{onToggleFavorite}
		{onClick}
		{onHoverEnter}
		{onHoverLeave}
	/>
{/if}
