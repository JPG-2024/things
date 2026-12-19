<script lang="ts">
	import type { ProfileStackCell } from '@/lib/utils/articleGridCells';
	import type { LayoutKey } from '@/stores/viewStore.svelte';
	import ArticleTitle from '@/components/ArticleItem/ArticleTitle.svelte';

	interface Props {
		cell: ProfileStackCell;
		/** Selects the layer geometry; the variants declare it explicitly. */
		variant: LayoutKey;
		/** Caps the number of visible layers; defaults to the whole preview. */
		maxThumbs?: number;
	}

	let { cell, variant, maxThumbs = undefined }: Props = $props();

	const preview = $derived.by(() => {
		const limit =
			maxThumbs === undefined ? cell.preview.length : Math.max(1, Math.trunc(maxThumbs));
		return cell.preview.slice(0, limit);
	});

	// Row fan was tuned for three thumbs. Spreading the same scale/fan budget
	// across more layers keeps the last thumb inside the fixed thumb box
	// (180px for article rows, 220px for the five-layer category rows).
	const rowGeometry = $derived.by(() => {
		const count = Math.max(1, preview.length);
		return {
			scaleStep: Math.min(0.2, 0.6 / Math.max(1, count - 1)),
			fanRatio: Math.min(0.26, 0.66 / Math.max(1, count - 1))
		};
	});

	// Overlap pile: the first article in profile display order anchors the pile
	// (straight, at the pile's top-left), and each older thumb steps down-right
	// and shrinks a little more behind it. The fan points DOWNWARD (positive y);
	// in grid the pile's bottom padding absorbs it, in row the thumb box clips
	// it. Steps come from --stack-fan-x/--stack-fan-y/--stack-scale-step,
	// declared per variant below. Scaling toward each layer's own center keeps
	// the fan spacing untouched; the transform order (translate, then scale)
	// matters: reversing it would compress the steps of deeper layers too.
	function layerStyle(index: number, total: number): string {
		const depth = index;
		const transform =
			`translate(calc(var(--stack-fan-x) * ${depth}), calc(var(--stack-fan-y) * ${depth})) ` +
			`scale(calc(1 - var(--stack-scale-step) * ${depth}))`;
		return `transform: ${transform}; z-index: ${total - index};`;
	}
</script>

<div
	class="articles-stack__pile"
	class:grid={variant === 'grid'}
	class:row={variant === 'row'}
	style={variant === 'row'
		? `--stack-fan-x: calc(var(--row-thumb-width, 100px) * ${rowGeometry.fanRatio}); --stack-scale-step: ${rowGeometry.scaleStep};`
		: undefined}
>
	<!-- Invisible spacer sets the pile's flow height; fan layers overflow it
	     downward into the pile's reserved bottom padding (grid) or into the row
	     thumb box, which clips them (row). -->
	<div
		class="articles-stack__spacer"
		class:grid={variant === 'grid'}
		class:row={variant === 'row'}
	></div>
	{#each preview as article, index (article.id)}
		<div
			class="articles-stack__layer"
			class:grid={variant === 'grid'}
			class:row={variant === 'row'}
			class:placeholder={!article.thumbnailSrc}
			style={layerStyle(index, preview.length)}
		>
			{#if index === 0 && !article.viewed}
				<span class="articles-stack__unread-dot" aria-hidden="true"></span>
			{/if}
			{#if article.thumbnailSrc}
				<img
					src={article.thumbnailSrc}
					alt={article.title ?? ''}
					loading="lazy"
					draggable="false"
				/>
			{:else}
				<div
					class="articles-stack__fallback"
					style={`background: ${article.primaryColor ?? article.mainColor ?? 'var(--gray-900)'};`}
				>
					{#if article.title}
						<ArticleTitle title={article.title.slice(0, 80)} />
					{/if}
				</div>
			{/if}
		</div>
	{/each}
</div>

<style>
	/* Each variant declares its own geometry, so the layer size for a mode is
	 * read from its selector instead of an inherited token. */

	.articles-stack__pile {
		position: relative;
	}

	/* Grid: 200px pile with room for the downward fan (previewCount - 1) steps
	 * plus corner lift from rotation; 40px covers up to 5 layers. */
	.articles-stack__pile.grid {
		width: 200px;
		padding-bottom: 40px;
		--stack-fan-x: 20px;
		--stack-fan-y: 19px;
		--stack-scale-step: 0.1;
	}

	/* Row: the pile fills the row thumb box, which clips the fan, so no bottom
	 * padding is reserved and the steps scale with the box. */
	.articles-stack__pile.row {
		width: var(--row-thumb-width, 100px);
		padding-bottom: 0;
		--stack-fan-x: calc(var(--row-thumb-width, 100px) * 0.26);
		--stack-fan-y: calc(var(--article-row-height, 60px) * 0);
		--stack-scale-step: 0.2;
	}

	.articles-stack__spacer {
		visibility: hidden;
	}

	/* Grid spacer keeps the 16:9 footprint of a layer, so the pile is exactly
	 * one layer tall at any column width. */
	.articles-stack__spacer.grid {
		height: 80px;
		aspect-ratio: 16 / 9;
	}

	.articles-stack__spacer.row {
		height: calc(var(--article-row-height, 60px) - 20px);
	}

	.articles-stack__layer {
		position: absolute;
		top: 0;
		left: 0;
		overflow: hidden;
		border-radius: var(--radius-md);
		border: 4px solid var(--article-border);
	}

	.articles-stack__layer.grid {
		width: 160px;
		height: 100px;
	}

	.articles-stack__layer.row {
		width: 100px;
		height: 60px;
	}

	.articles-stack__layer img {
		width: 100%;
		height: 100%;
		object-fit: cover;
		display: block;
	}

	.articles-stack__fallback {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 100%;
		padding: 0.4rem;
		color: rgba(255, 255, 255, 0.75);
		font-size: 0.6rem;
		line-height: 1.15;
		text-align: center;
		overflow: hidden;
	}

	/* Front-thumbnail unread marker: kept inside the layer's rounded corner
	 * (the layer clips its overflow) so it tracks the anchor thumb's transform. */
	.articles-stack__unread-dot {
		position: absolute;
		top: 0.25rem;
		right: 0.25rem;
		width: 10px;
		height: 10px;
		border-radius: 50%;
		background: var(--primary-color);
		z-index: 10;
		pointer-events: none;
	}
</style>
