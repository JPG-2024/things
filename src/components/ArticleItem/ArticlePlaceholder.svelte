<script lang="ts">
	import type { LayoutKey } from '@/stores/viewStore.svelte';

	interface Props {
		layoutKey?: LayoutKey;
		thumbWidth?: number;
		thumbHeight?: number;
	}

	let { layoutKey = 'grid', thumbWidth = undefined, thumbHeight = undefined }: Props = $props();

	const thumbStyle = $derived(
		thumbWidth !== undefined && thumbHeight !== undefined
			? `width: ${thumbWidth}px; height: ${thumbHeight}px;`
			: undefined
	);
</script>

<div class="placeholder" class:row={layoutKey === 'row'} aria-hidden="true">
	<div class="thumb shimmer" style={thumbStyle}></div>
</div>

<style>
	.placeholder {
		display: flex;
		flex-direction: column;
		align-items: center;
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

	/* Row placeholders take the same fixed box as the real row cells, so the
	 * skeleton lines up with the article thumbnails and stack thumbs. */
	.placeholder.row .thumb {
		width: var(--row-thumb-width);
		height: var(--article-row-height);
		aspect-ratio: auto;
		flex-shrink: 0;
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
