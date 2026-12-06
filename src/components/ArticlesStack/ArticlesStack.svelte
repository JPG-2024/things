<script lang="ts">
	import { tooltip } from '@/lib/actions/tooltip';
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import type { LayoutKey } from '@/stores/viewStore.svelte';
	import FavoriteButton from '@/components/FavoriteButton.svelte';
	import Icon from '@/components/Icon.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import ArticlesStackRow from './ArticlesStackRow.svelte';
	import ArticlesStackGrid from './ArticlesStackGrid.svelte';

	interface Props {
		cell: ProfileStackCell;
		/** Matches ArticleItem's row/grid variants; `row` renders a compact pile. */
		layoutKey?: LayoutKey;
		/** Navigates to the profile page; ArticleList supplies the default. */
		onClick: (cell: ProfileStackCell) => void;
	}

	let { cell, layoutKey = undefined, onClick }: Props = $props();

	const isRowMode = $derived(layoutKey === 'row');

	// Newest article in profile display order anchors the pile (index 0) and owns the unread dot.
	const frontArticle = $derived(cell.preview[0]);

	// Grid mode only: row mode already prints the front title beside the thumb,
	// so no popup there (mirrors ArticleItem's resolvedTooltip rule).
	const stackTooltip = $derived(isRowMode ? null : (frontArticle?.title ?? null));
</script>

<button
	type="button"
	class="articles-stack"
	class:row={isRowMode}
	onclick={() => onClick(cell)}
	use:tooltip={{ content: stackTooltip, variant: 'title' }}
>
	{#if isRowMode}
		<ArticlesStackRow {cell} />
	{:else}
		<ArticlesStackGrid {cell} />
	{/if}
	{#if cell.hasFavorite}
		<!-- Favorite marker at the card's top-right corner, the same spot
		     ArticleItem hangs its star. FavoriteButton's marker mode renders a
		     span (no nested button inside the stack button) and takes the known
		     state so it doesn't refetch per card. The pile layers stay below
		     (their z-index is capped by the preview count), so it reads over the
		     whole stack. -->
		<span class="articles-stack__favorite" aria-hidden="true">
			<FavoriteButton url={frontArticle?.url ?? null} marker favorite={cell.hasFavorite} />
		</span>
	{/if}
	<!-- Attribution at the stack card's bottom-left corner (mirrors
	     ArticleItem's thumb). Non-interactive: the stack button keeps
	     navigating to the profile page. -->
	<span class="articles-stack__profile" aria-hidden="true">
		{#if frontArticle?.profilePictureSrc}
			<ProfileThumb src={frontArticle.profilePictureSrc} size={30} decorative />
		{:else if frontArticle?.url?.startsWith('raw-')}
			<span class="articles-stack__raw-badge">
				<Icon name="ClipboardType" size={20} color="var(--bg-color)" />
			</span>
		{/if}
	</span>
</button>

<style>
	.articles-stack {
		display: flex;
		align-items: center;
		justify-content: flex-start;
		width: 100%;
		background: transparent;
		border: none;
		cursor: pointer;
		font: inherit;
		color: inherit;
		/* Anchor for the favorite star (same corner ArticleItem uses). */
		position: relative;
	}

	/* Row mode mirrors ArticleItemRow: thumb box on the left, single-line
	 * all-small-caps title in the title position. */
	.articles-stack.row {
		justify-content: flex-start;
		gap: 0.5rem;
	}

	/* Favorite marker: same top-right corner as ArticleItem's star. The star
	   itself is FavoriteButton in marker mode (span, non-interactive: the
	   stack button navigates to the profile). It renders after the pile, so
	   the layers never cover it. */
	.articles-stack__favorite {
		position: absolute;
		top: 0.25rem;
		right: 0.25rem;
		display: flex;
		align-items: center;
		justify-content: center;
		line-height: 0;
		z-index: 9;
		pointer-events: none;
	}

	/* Profile attribution at the stack card's bottom-left corner (the star
	   mirrors it at the top-right). z-index 11 clears the pile layers (capped
	   at the preview count) and the favorite marker (9); pointer-events keep
	   the click on the stack button. */
	.articles-stack__profile {
		position: absolute;
		left: -2rem;
		top: 0.25rem;
		z-index: 11;
	}

	.articles-stack__profile :global(.profile-thumb) {
		box-shadow:
			0 0 0 1px rgba(0, 0, 0, 0.4),
			0 1px 2px rgba(0, 0, 0, 0.35);
	}

	/* Raw-text stack: no profile/domain picture, so the same icon the
	   Topbar falls back to in postview, shaped like the avatar. */
	.articles-stack__raw-badge {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 22px;
		height: 22px;
	}
</style>
