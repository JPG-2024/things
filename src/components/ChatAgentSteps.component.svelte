<script lang="ts">
	import Icon from '@/components/Icon.svelte';

	interface Step {
		id: string;
		name: string;
		args: string;
		result: string;
		done: boolean;
	}

	let { steps }: { steps: Step[] } = $props();

	function iconFor(name: string): string {
		if (name === 'search_raw_content') return 'Search';
		if (name === 'read_raw_content') return 'BookOpen';
		return 'Wrench';
	}

	function headline(step: Step): string {
		if (!step.done) return 'running…';
		return step.result.split('\n')[0]?.trim().slice(0, 140) || 'sin resultado';
	}
</script>

{#if steps.length > 0}
	<div class="agent-steps">
		{#each steps as step (step.id)}
			<details class="agent-step">
				<summary class="agent-step__summary">
					<Icon name={iconFor(step.name)} size={13} />
					<span class="agent-step__name">{step.name}</span>
					<span class="agent-step__args">{step.args}</span>
					<span class="agent-step__result" class:agent-step__result--pending={!step.done}>
						{headline(step)}
					</span>
				</summary>
				<div class="agent-step__body">
					<span class="agent-step__label">Arguments</span>
					<pre>{step.args}</pre>
					<span class="agent-step__label">Result</span>
					<pre>{step.result || '(empty)'}</pre>
				</div>
			</details>
		{/each}
	</div>
{/if}

<style>
	.agent-steps {
		display: flex;
		flex-direction: column;
		gap: 0.2rem;
		margin-bottom: 0.5rem;
	}

	.agent-step {
		font-size: 0.68rem;
		border-left: 2px solid rgba(255, 255, 255, 0.12);
		padding-left: 0.4rem;
	}

	.agent-step__summary {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		cursor: pointer;
		list-style: none;
		color: rgba(255, 255, 255, 0.55);
	}

	.agent-step__summary::-webkit-details-marker {
		display: none;
	}

	.agent-step__name {
		color: var(--primary-color);
		white-space: nowrap;
	}

	.agent-step__args {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		opacity: 0.65;
	}

	.agent-step__result {
		margin-left: auto;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.agent-step__result--pending {
		font-style: italic;
		opacity: 0.6;
	}

	.agent-step__body {
		padding: 0.3rem 0 0.1rem;
	}

	.agent-step__label {
		font-size: 0.6rem;
		text-transform: uppercase;
		opacity: 0.5;
	}

	.agent-step__body pre {
		margin: 0.15rem 0 0.35rem;
		max-height: 10rem;
		overflow: auto;
		white-space: pre-wrap;
		word-break: break-word;
		font-size: 0.65rem;
		color: rgba(255, 255, 255, 0.6);
	}
</style>
