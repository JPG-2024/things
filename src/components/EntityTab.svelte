<script lang="ts">
	import type { Snippet } from 'svelte';
	import EntityViewToggle from '@/components/EntityViewToggle.svelte';
	import type { EntityListLayout } from '@/stores/viewStore.svelte';

	interface Props {
		layout?: EntityListLayout;
		children: Snippet;
	}

	let { layout = $bindable('row'), children }: Props = $props();
</script>

<div class="entity-tab">
	<EntityViewToggle bind:layout />
	<div class="entity-tab__content">
		{@render children()}
	</div>
</div>

<style>
	.entity-tab {
		width: 100%;
		padding-inline: 1rem;
		box-sizing: border-box;
	}

	.entity-tab__content {
		min-width: 0;
	}
</style>
