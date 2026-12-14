<script lang="ts">
	import Modal from '@/components/Modal.svelte';
	import Spacer from '@/components/Spacer.component.svelte';
	import AgentEditor from '@/components/AgentEditor.svelte';

	type Props = {
		show?: boolean;
		onClose: () => void;
	};

	let { show = false, onClose }: Props = $props();

	/**
	 * Conversation editor: one AgentEditor over the global agent list. The
	 * active agent feeds plain chat, the windows path, the agent loop and the
	 * voice mode; edits apply to the next turn and persist through
	 * `settingsStore`.
	 */
</script>

<Modal {show} {onClose}>
	<div class="conversation-modal">
		<header class="conversation-header">
			<h2>Conversation</h2>
			<p class="conversation-note">
				The active agent supplies the system prompt, sampling and tools of every chat, voice turn
				and long-article question. Edits are saved automatically.
			</p>
		</header>

		<Spacer title="Agents" icon="Bot" defaultOpen={true}>
			<AgentEditor />
		</Spacer>
	</div>
</Modal>

<style>
	.conversation-modal {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
		padding: 2rem;
		width: 100%;
	}

	.conversation-header h2 {
		margin: 0 0 0.5rem;
		font-family: var(--font-secondary);
		font-size: 1.05rem;
		color: var(--primary-color);
		text-transform: capitalize;
	}

	.conversation-note {
		margin: 0;
		font-size: 0.78rem;
		opacity: 0.65;
		line-height: 1.5;
	}
</style>
