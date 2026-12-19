<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		left?: Snippet;
		right?: Snippet;
		class?: string;
	}

	let { left, right, class: className = '' }: Props = $props();
</script>

<div class="page-toolbar {className}">
	<div class="page-toolbar__inner page-content">
		<div class="page-toolbar__left">{@render left?.()}</div>
		<div class="page-toolbar__right">{@render right?.()}</div>
	</div>
</div>

<style>
	.page-toolbar {
		--toolbar-padding: 2rem;
		width: 100%;
		flex-shrink: 0;
		padding: var(--toolbar-padding);
	}

	.page-toolbar__inner {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 1rem;
	}

	.page-toolbar__left {
		display: flex;
		align-items: center;
		min-width: 0;
		flex: 1 1 auto;
	}

	.page-toolbar__right {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 1rem;
		flex: 0 0 auto;
		padding: 0.5rem 1rem;
		border-radius: var(--radius-lg);
		border-bottom: 1px solid rgba(255, 255, 255, 0.103);
	}
</style>
