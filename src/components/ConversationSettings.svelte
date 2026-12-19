<script lang="ts">
	import AgentEditor from '@/components/AgentEditor.svelte';
	import Icon from '@/components/Icon.svelte';
	import { viewState } from '@/stores/viewStore.svelte';

	/**
	 * Voice mode's settings drawer. It shows the same agent editor as the chat
	 * modal: the active agent is global, so the two surfaces never drift.
	 */
</script>

<div class="panel">
	<h2>
		<Icon name="MessageSquare" size={30} color={viewState.primaryColor} />
		<span>Conversation Settings</span>
	</h2>

	<AgentEditor />
</div>

<style>
	.panel {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 1rem;
		padding: 3rem 1.5rem;
		border-radius: var(--radius-md);
		background-color: rgba(255, 255, 255, 0.02);
	}

	h2 {
		margin: 0 0 0.5rem 0;
		font-size: 1.1rem;
		color: var(--primary-color);
		display: flex;
		gap: 1rem;
		align-items: center;
	}
</style>
