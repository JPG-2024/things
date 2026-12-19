<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import SearchDropdown from './SearchDropdown.component.svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { hasAgentTools } from '@/runners/agent/definitions';

	interface Props {
		/** Selected agent id; the store owns the list and the active id. */
		value?: string;
		onSelect?: (id: string) => void;
		tooltip?: string;
		size?: number;
		/** `end` opens the panel leftward, for triggers sitting at a right edge. */
		align?: 'start' | 'end';
	}

	let {
		value = $bindable(''),
		onSelect,
		tooltip = 'chat agent',
		size = 20,
		align = 'start'
	}: Props = $props();

	// The subtitle is what tells a plain chat agent from one that runs the loop.
	const options = $derived(
		viewState.chatAgents.map((agent) => ({
			label: agent.name,
			value: agent.id,
			description: hasAgentTools(agent) ? `${agent.toolNames.length} tools` : 'plain chat'
		}))
	);

	const usesTools = $derived(hasAgentTools(viewState.activeChatAgent));
</script>

<div class="agent-dropdown" class:panel-end={align === 'end'}>
	<SearchDropdown
		bind:value
		{options}
		capitalize={false}
		placeholder="Agent"
		searchPlaceholder="Search agent..."
		onSelect={(option) => onSelect?.(option.value)}
	>
		{#snippet trigger()}
			<Icon
				name="Bot"
				{size}
				color={usesTools ? 'var(--primary-color)' : 'var(--gray-200)'}
				tooltipProps={{ content: tooltip }}
			/>
		{/snippet}
	</SearchDropdown>
</div>

<style>
	.agent-dropdown {
		display: inline-flex;
	}

	/* The trigger sits at a right edge in `end` mode: open the panel leftward
	   so it stays inside the content column. */
	.agent-dropdown.panel-end :global(.search-dropdown.icon-trigger .panel) {
		left: auto;
		right: 0;
	}
</style>
