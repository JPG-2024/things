<script lang="ts">
	import Modal from '@/components/Modal.svelte';
	import Textarea from '@/components/inputs/Textarea.component.svelte';
	import { promptState, PROMPT_DEFAULTS, type PromptKey } from '@/stores/promptStore.svelte';

	type Props = {
		show?: boolean;
		onClose: () => void;
	};

	let { show = false, onClose }: Props = $props();

	/**
	 * The editable messages of the window analytic, the chat's reasoning-title
	 * instruction and the clipboard explainer.
	 */
	const fields: { key: PromptKey; label: string; hint: string }[] = [
		{
			key: 'windowSystem',
			label: 'Summary · System prompt (all windows)',
			hint: 'Role given to every window call, including the final merge.'
		},
		{
			key: 'windowUser',
			label: 'Summary · Window instruction',
			hint: 'Asked for each window; the window text is appended below it.'
		},
		{
			key: 'finalUser',
			label: 'Summary · Final result instruction',
			hint: 'Asked once over the joined window or chapter summaries.'
		},
		{
			key: 'entitiesSystem',
			label: 'Entities · System prompt',
			hint: 'Role given to the article-level named-entity extraction call.'
		},
		{
			key: 'entitiesUser',
			label: 'Entities · Extraction instruction',
			hint: 'Asked once over the joined window summaries; the schema constrains the JSON answer.'
		},
		{
			key: 'chapterSystem',
			label: 'Chapters · System prompt',
			hint: 'Role given to every chapter summary call.'
		},
		{
			key: 'chapterUser',
			label: 'Chapters · Chapter instruction',
			hint: 'Asked for each chapter; the chapter title and text are appended below it.'
		},
		{
			key: 'reasoningTitle',
			label: 'Chat · Reasoning title instruction',
			hint: 'Asked over each finished reasoning trace; its answer becomes the panel heading.'
		},
		{
			key: 'agentExplainSystem',
			label: 'Agent answer · System prompt',
			hint: 'Role of the clipboard explainer. The clipboard text is appended at runtime, not here.'
		},
		{
			key: 'agentExplainUser',
			label: 'Agent answer · User instruction',
			hint: 'First message sent by the explain-clipboard icon. The clipboard travels as context.'
		}
	];
</script>

<Modal {show} {onClose}>
	<div class="prompts-modal">
		<header class="prompts-header">
			<h2>Prompts</h2>
			<p class="prompts-note">
				Edits apply to the next run and are saved automatically. Clear a field to go back to its
				default. The response language is added to the message from Settings, never here.
			</p>
		</header>

		<div class="prompts-fields">
			{#each fields as field (field.key)}
				<section class="prompt-field" class:customized={promptState.isCustomized(field.key)}>
					<div class="prompt-heading">
						<span class="prompt-label">{field.label}</span>
						{#if promptState.isCustomized(field.key)}
							<button
								type="button"
								class="reset-btn"
								onclick={() => promptState.set(field.key, '')}
							>
								reset
							</button>
						{/if}
					</div>
					<p class="prompt-hint">{field.hint}</p>
					<Textarea
						rows={4}
						bind:value={promptState[field.key]}
						placeholder={PROMPT_DEFAULTS[field.key]}
					/>
				</section>
			{/each}
		</div>
	</div>
</Modal>

<style>
	.prompts-modal {
		display: flex;
		flex-direction: column;
		gap: 1.5rem;
		width: 100%;
	}

	.prompts-header h2 {
		margin: 0 0 0.5rem;
		font-family: var(--font-secondary);
		font-size: 1.05rem;
		color: var(--primary-color);
		text-transform: capitalize;
	}

	.prompts-note {
		margin: 0;
		font-size: 0.78rem;
		opacity: 0.65;
		line-height: 1.5;
	}

	.prompts-fields {
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
	}

	.prompt-field {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}

	.prompt-heading {
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
	}

	.prompt-label {
		font-family: var(--font-secondary);
		font-size: 0.82rem;
		font-weight: 600;
		opacity: 0.9;
	}

	.prompt-field.customized .prompt-label {
		color: var(--primary-color);
		opacity: 1;
	}

	.prompt-hint {
		margin: 0;
		font-size: 0.72rem;
		opacity: 0.5;
	}

	.reset-btn {
		margin-left: auto;
		background: none;
		border: none;
		padding: 0;
		cursor: pointer;
		font-size: 0.7rem;
		opacity: 0.6;
		color: var(--primary-color);
		text-decoration: underline;
		text-underline-offset: 2px;
	}

	.reset-btn:hover {
		opacity: 1;
	}
</style>
