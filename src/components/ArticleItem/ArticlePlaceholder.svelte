<script lang="ts">
	import { ARTICLE_THUMBNAIL_SIZES, type ArticleThumbnailSize } from '@/constants';
	import type { ArticleContentMode, LayoutKey } from '@/stores/viewStore.svelte';

	interface Props {
		layoutKey?: LayoutKey;
		thumbnailSize?: ArticleThumbnailSize;
		contentMode?: ArticleContentMode;
	}

	let { layoutKey = 'grid', thumbnailSize = undefined, contentMode = undefined }: Props = $props();

	const size = $derived(
		thumbnailSize && thumbnailSize !== 'fill' ? ARTICLE_THUMBNAIL_SIZES[thumbnailSize] : undefined
	);
</script>

<div class="placeholder" class:row={layoutKey === 'row'} aria-hidden="true">
	<div
		class="thumb shimmer"
		class:sized={!!size}
		style={size ? `width: ${size.width}px; height: ${size.height}px;` : undefined}
	></div>
	<!-- 	<div class="bars" class:wide={layoutKey === 'row'}>
		<div class="bar shimmer"></div>
		{#if layoutKey === 'row' || contentMode !== 'thumbnail'}
			<div class="bar shimmer short"></div>
		{/if}
	</div> -->
</div>

<style>
	.placeholder {
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 0.8rem;
		width: 80%;
		padding: 0.3rem;
		pointer-events: none;
	}

	.placeholder.row {
		flex-direction: row;
		align-items: center;
	}

	.thumb {
		width: 100%;
		aspect-ratio: 16 / 9;
		border-radius: var(--radius-md);
	}

	.thumb.sized {
		aspect-ratio: auto;
		flex-shrink: 0;
	}

	.bars {
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		width: 100%;
	}

	.bars.wide {
		padding-left: 0.5rem;
	}

	.bar {
		height: 0.7rem;
		border-radius: var(--radius-sm);
	}

	.bar.short {
		width: 60%;
	}

	.shimmer {
		background: linear-gradient(
			100deg,
			transparent 30%,
			color-mix(in srgb, var(--primary-color) 20%, transparent) 50%,
			transparent 70%
		);
		background-size: 200% 100%;
		animation: shimmer 1.4s linear infinite;
	}

	@keyframes shimmer {
		to {
			background-position-x: -200%;
		}
	}
</style>
