<script lang="ts">
	import Icon from './Icon.svelte';

	interface Props {
		favorite: boolean;
		/** Non-interactive marker (stack piles): a span, so it can live inside a
		 *  clickable card without nesting buttons. */
		marker?: boolean;
		onToggle?: () => void;
		size?: number;
		className?: string;
	}

	let { favorite, marker = false, onToggle, size, className = '' }: Props = $props();
</script>

{#if marker}
	<span class="favorite-button" class:favorite aria-hidden="true">
		<Icon name="Star" {size} color="yellow" />
	</span>
{:else}
	<button
		class="full-content-button favorite-button {className}"
		class:favorite
		onclick={() => onToggle?.()}
	>
		<Icon
			name="Star"
			{size}
			color="yellow"
			tooltipProps={{ content: favorite ? 'Remove from favorites' : 'Add to favorites' }}
		/>
	</button>
{/if}

<style>
	.full-content-button {
		background: none;
		border: none;
		cursor: pointer;
		border-radius: var(--radius-sm);
		transition: background-color 0.2s;
		display: flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
	}

	.full-content-button:hover {
		background-color: var(--hover-bg);
	}

	/* Marker mode: same star fill rules, flex layout without button chrome. */
	span.favorite-button {
		display: flex;
		align-items: center;
		justify-content: center;
	}

	/* Outlined star when unfilled, solid primary once saved. */
	.favorite-button :global(svg) {
		fill: transparent;
		transition: fill 0.15s;
	}

	.favorite-button.favorite :global(svg) {
		fill: yellow;
	}
</style>
