<script lang="ts">
	import Tabs from '@/components/Tabs.svelte';
	import type { EntityListLayout } from '@/stores/viewStore.svelte';

	interface Props {
		layout?: EntityListLayout;
	}

	let { layout = $bindable('row') }: Props = $props();

	const viewTabs = [
		{ id: 'row', label: 'Row', icon: 'LayoutList' },
		{ id: 'grid', label: 'Grid', icon: 'LayoutGrid' }
	];

	// Local mirror for bind:activeTab; the effect keeps it aligned when the
	// persisted layout changes outside this control.
	// eslint-disable-next-line svelte/prefer-writable-derived
	let activeTab = $state<string>(layout);
	$effect(() => {
		activeTab = layout;
	});

	function handleTabChange(tabId: string) {
		if (tabId === 'row' || tabId === 'grid') layout = tabId;
	}
</script>

<div class="entity-view-toggle">
	<Tabs
		tabs={viewTabs}
		bind:activeTab
		onTabChange={handleTabChange}
		iconSize={22}
		iconOnly
	/>
</div>

<style>
	.entity-view-toggle {
		position: fixed;
		top: 1rem;
		right: 1rem;
		z-index: 5;
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 1rem;
		padding: 1.5rem 1rem;
		border-radius: var(--radius-lg);
		width: max-content;
		background: transparent;
	}
</style>
