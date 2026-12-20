<script lang="ts">
	import Icon from '@/components/Icon.svelte';
	import Textarea from '@/components/inputs/Textarea.component.svelte';
	import TextField from '@/components/inputs/fields/TextField.component.svelte';
	import NumberField from '@/components/inputs/fields/NumberField.component.svelte';
	import CheckboxField from '@/components/inputs/fields/CheckboxField.component.svelte';
	import FieldsRow from '@/components/inputs/fields/FieldsRow.component.svelte';
	import SearchDropdown from '@/components/inputs/SearchDropdown.component.svelte';
	import RangeSelector from '@/components/inputs/RangeSelector.svelte';
	import { CHAT_REASONING_EFFORT_OPTIONS, viewState } from '@/stores/viewStore.svelte';
	import {
		AGENT_LOOP_RANGES,
		AGENT_SAMPLING_DEFAULTS,
		AGENT_SAMPLING_RANGES,
		AGENT_SEARCH_KNOB_RANGES,
		DEFAULT_AGENT_SYSTEM_PROMPT,
		createChatAgent,
		hasAgentTools,
		type ChatAgentDefinition
	} from '@/runners/agent/definitions';
	import { AGENT_SEARCH_KNOB_DEFAULTS, AGENT_TOOLS } from '@/runners/agent/tools';

	/**
	 * CRUD over chat agents. The picker chooses *which* agent is edited; the
	 * chat mode only changes from the bar (`Use` makes that explicit), so
	 * retouching a saved agent never swaps the mode mid-conversation.
	 */

	let editId = $state(viewState.chatActiveAgentId);

	const editedAgent = $derived(
		viewState.chatAgents.find((agent) => agent.id === editId) ?? viewState.activeChatAgent
	);
	const isActive = $derived(editedAgent.id === viewState.chatActiveAgentId);
	const canDelete = $derived(viewState.chatAgents.length > 1);
	const usesTools = $derived(hasAgentTools(editedAgent));
	const promptCustomized = $derived(editedAgent.systemPrompt.trim() !== '');

	const agentOptions = $derived(
		viewState.chatAgents.map((agent) => ({
			label: agent.name,
			value: agent.id,
			description: hasAgentTools(agent) ? `${agent.toolNames.length} tools` : 'plain chat'
		}))
	);

	// A deleted agent (or a store reload) must never leave the editor pointing
	// at a ghost.
	$effect(() => {
		if (!viewState.chatAgents.some((agent) => agent.id === editId)) {
			editId = viewState.activeChatAgent.id;
		}
	});

	function patch(changes: Partial<ChatAgentDefinition>): void {
		Object.assign(editedAgent, changes);
	}

	function patchSampling(key: keyof ChatAgentDefinition['sampling'], value: number): void {
		editedAgent.sampling[key] = value;
	}

	function patchKnobs(key: keyof ChatAgentDefinition['searchKnobs'], value: number): void {
		editedAgent.searchKnobs[key] = value;
	}

	function toggleTool(name: string, checked: boolean): void {
		const names = editedAgent.toolNames;
		const index = names.indexOf(name);
		if (checked && index === -1) names.push(name);
		if (!checked && index !== -1) names.splice(index, 1);
		// A tool-less agent cannot force or wait for tool calls.
		if (names.length === 0) patch({ toolChoice: 'auto', minToolCalls: 0 });
	}

	function resetPrompt(): void {
		patch({ systemPrompt: '' });
	}

	function resetSampling(): void {
		patch({ sampling: { ...AGENT_SAMPLING_DEFAULTS } });
	}

	function resetKnobs(): void {
		patch({ searchKnobs: { ...AGENT_SEARCH_KNOB_DEFAULTS } });
	}

	function addAgent(): void {
		const agent = createChatAgent(
			`Agent ${viewState.chatAgents.length + 1}`,
			viewState.chatAgents.map((entry) => entry.id)
		);
		viewState.addChatAgent(agent);
		editId = agent.id;
	}

	function deleteAgent(): void {
		if (!viewState.removeChatAgent(editedAgent.id)) return;
		editId = viewState.activeChatAgent.id;
	}

	function useAgent(): void {
		viewState.setActiveChatAgent(editedAgent.id);
	}
</script>

<div class="agent-editor">
	<div class="agent-editor__picker">
		<SearchDropdown
			options={agentOptions}
			bind:value={editId}
			capitalize={false}
			placeholder="Agent"
			searchPlaceholder="Search agent..."
		/>
		<div class="agent-editor__actions">
			{#if !isActive}
				<button
					type="button"
					class="agent-editor__action agent-editor__action--use"
					onclick={useAgent}
					title="Answer with this agent from now on"
				>
					<Icon name="Play" size={13} />
					use
				</button>
			{:else}
				<span class="agent-editor__active-badge">active</span>
			{/if}
			<button type="button" class="agent-editor__action" onclick={addAgent} title="Create agent">
				<Icon name="Plus" size={13} />
				new
			</button>
			<button
				type="button"
				class="agent-editor__action"
				disabled={!canDelete}
				onclick={deleteAgent}
				title={canDelete ? 'Delete this agent' : 'The last agent cannot be deleted'}
			>
				<Icon name="Trash2" size={13} />
				delete
			</button>
		</div>
	</div>

	<h3 class="agent-editor__title">Identity</h3>
	<TextField label="Name" value={editedAgent.name} onChange={(value) => patch({ name: value })} />

	<section class="agent-editor__block">
		<div class="agent-editor__heading">
			<span class="agent-editor__label">System prompt</span>
			{#if promptCustomized}
				<button type="button" class="agent-editor__reset" onclick={resetPrompt}>reset</button>
			{/if}
		</div>
		<p class="agent-editor__hint">
			Rules this agent follows in every reply. Empty = built-in prompt of its kind.
		</p>
		<Textarea
			rows={6}
			value={editedAgent.systemPrompt}
			placeholder={DEFAULT_AGENT_SYSTEM_PROMPT}
			onChange={(value) => patch({ systemPrompt: value })}
		/>
	</section>

	<h3 class="agent-editor__title">Tools</h3>
	<p class="agent-editor__hint">
		{usesTools
			? 'The turn runs the agent loop: the model may search and read before answering.'
			: 'No tools: this agent answers in one pass (plain chat).'}
	</p>
	<div class="agent-editor__tools">
		{#each Object.values(AGENT_TOOLS) as tool (tool.schema.function.name)}
			<CheckboxField
				label={tool.schema.function.name}
				tooltip={tool.summary}
				checked={editedAgent.toolNames.includes(tool.schema.function.name)}
				onChange={(checked) => toggleTool(tool.schema.function.name, checked)}
			/>
		{/each}
	</div>
	<div class="agent-editor__tools-options">
		{#if usesTools}
			<CheckboxField
				label="Force a tool call"
				tooltip="Sets tool_choice to 'required': the model must call a tool before answering."
				checked={editedAgent.toolChoice === 'required'}
				onChange={(checked) => patch({ toolChoice: checked ? 'required' : 'auto' })}
			/>
		{/if}
	</div>

	<h3 class="agent-editor__title">Loop</h3>
	<FieldsRow columns={2}>
		<NumberField
			label="Max iterations"
			min={AGENT_LOOP_RANGES.maxIterations[0]}
			max={AGENT_LOOP_RANGES.maxIterations[1]}
			tooltip="Upper bound of tool-call iterations in one turn."
			value={editedAgent.maxIterations}
			onChange={(value) => patch({ maxIterations: value })}
		/>
		<NumberField
			label="Min tool calls"
			min={AGENT_LOOP_RANGES.minToolCalls[0]}
			max={AGENT_LOOP_RANGES.minToolCalls[1]}
			disabled={!usesTools}
			tooltip="Distinct successful tool calls required before an answer is accepted."
			value={editedAgent.minToolCalls}
			onChange={(value) => patch({ minToolCalls: value })}
		/>
	</FieldsRow>
	<FieldsRow columns={2}>
		<RangeSelector
			id="agent-iteration-effort"
			label="Loop reasoning"
			disabled={!usesTools}
			tooltip="Reasoning effort for the tool-deciding calls."
			values={CHAT_REASONING_EFFORT_OPTIONS}
			value={editedAgent.iterationEffort}
			onChange={(value) => patch({ iterationEffort: value })}
		/>
		<RangeSelector
			id="agent-brief-effort"
			label="Brief reasoning"
			disabled={!usesTools}
			tooltip="Reasoning effort for the short per-article answers."
			values={CHAT_REASONING_EFFORT_OPTIONS}
			value={editedAgent.briefEffort}
			onChange={(value) => patch({ briefEffort: value })}
		/>
	</FieldsRow>
	<NumberField
		label="Brief body cap (chars)"
		min={AGENT_LOOP_RANGES.briefBodyCapChars[0]}
		max={AGENT_LOOP_RANGES.briefBodyCapChars[1]}
		disabled={!usesTools}
		tooltip="Article characters sent to the short per-article brief. The loop keeps reading up to the read cap."
		value={editedAgent.briefBodyCapChars}
		onChange={(value) => patch({ briefBodyCapChars: value })}
	/>

	<section class="agent-editor__block">
		<div class="agent-editor__heading">
			<span class="agent-editor__label">Search knobs</span>
			<button type="button" class="agent-editor__reset" onclick={resetKnobs}>reset</button>
		</div>
		<FieldsRow columns={2}>
			<NumberField
				label="Match context (chars)"
				min={AGENT_SEARCH_KNOB_RANGES.contextChars[0]}
				max={AGENT_SEARCH_KNOB_RANGES.contextChars[1]}
				disabled={!usesTools}
				tooltip="Raw-content characters kept on each side of a search match."
				value={editedAgent.searchKnobs.contextChars}
				onChange={(value) => patchKnobs('contextChars', value)}
			/>
			<NumberField
				label="Snippet cap (chars)"
				min={AGENT_SEARCH_KNOB_RANGES.snippetCapChars[0]}
				max={AGENT_SEARCH_KNOB_RANGES.snippetCapChars[1]}
				disabled={!usesTools}
				tooltip="Total length cap of one search snippet; the match itself is never cut."
				value={editedAgent.searchKnobs.snippetCapChars}
				onChange={(value) => patchKnobs('snippetCapChars', value)}
			/>
		</FieldsRow>
		<FieldsRow columns={2}>
			<NumberField
				label="Search results cap"
				min={AGENT_SEARCH_KNOB_RANGES.resultCap[0]}
				max={AGENT_SEARCH_KNOB_RANGES.resultCap[1]}
				disabled={!usesTools}
				tooltip="How many articles one search_raw_content call may list."
				value={editedAgent.searchKnobs.resultCap}
				onChange={(value) => patchKnobs('resultCap', value)}
			/>
			<NumberField
				label="Links result cap"
				min={AGENT_SEARCH_KNOB_RANGES.linksResultCap[0]}
				max={AGENT_SEARCH_KNOB_RANGES.linksResultCap[1]}
				disabled={!usesTools}
				tooltip="How many links one extract_web_links call may list."
				value={editedAgent.searchKnobs.linksResultCap}
				onChange={(value) => patchKnobs('linksResultCap', value)}
			/>
		</FieldsRow>
		<FieldsRow columns={2}>
			<NumberField
				label="Current list cap"
				min={AGENT_SEARCH_KNOB_RANGES.currentListCap[0]}
				max={AGENT_SEARCH_KNOB_RANGES.currentListCap[1]}
				disabled={!usesTools}
				tooltip="How many links one list_current_articles call may list."
				value={editedAgent.searchKnobs.currentListCap}
				onChange={(value) => patchKnobs('currentListCap', value)}
			/>
			<NumberField
				label="Read body cap (chars)"
				min={AGENT_SEARCH_KNOB_RANGES.readBodyCapChars[0]}
				max={AGENT_SEARCH_KNOB_RANGES.readBodyCapChars[1]}
				disabled={!usesTools}
				tooltip="Body characters one read tool call may return before it is truncated."
				value={editedAgent.searchKnobs.readBodyCapChars}
				onChange={(value) => patchKnobs('readBodyCapChars', value)}
			/>
		</FieldsRow>
	</section>

	<section class="agent-editor__block">
		<div class="agent-editor__heading">
			<span class="agent-editor__label">Sampling</span>
			<button type="button" class="agent-editor__reset" onclick={resetSampling}>reset</button>
		</div>
		<FieldsRow columns={2}>
			<NumberField
				label="Temperature"
				min={AGENT_SAMPLING_RANGES.temperature[0]}
				max={AGENT_SAMPLING_RANGES.temperature[1]}
				step={0.1}
				integer={false}
				precision={2}
				value={editedAgent.sampling.temperature}
				onChange={(value) => patchSampling('temperature', value)}
			/>
			<NumberField
				label="Max tokens"
				min={AGENT_SAMPLING_RANGES.maxTokens[0]}
				max={AGENT_SAMPLING_RANGES.maxTokens[1]}
				step={100}
				value={editedAgent.sampling.maxTokens}
				onChange={(value) => patchSampling('maxTokens', value)}
			/>
		</FieldsRow>
		<FieldsRow columns={2}>
			<NumberField
				label="Top P"
				min={AGENT_SAMPLING_RANGES.topP[0]}
				max={AGENT_SAMPLING_RANGES.topP[1]}
				step={0.05}
				integer={false}
				precision={2}
				value={editedAgent.sampling.topP}
				onChange={(value) => patchSampling('topP', value)}
			/>
			<NumberField
				label="Frequency penalty"
				min={AGENT_SAMPLING_RANGES.frequencyPenalty[0]}
				max={AGENT_SAMPLING_RANGES.frequencyPenalty[1]}
				step={0.1}
				integer={false}
				precision={2}
				value={editedAgent.sampling.frequencyPenalty}
				onChange={(value) => patchSampling('frequencyPenalty', value)}
			/>
		</FieldsRow>
		<NumberField
			label="Presence penalty"
			min={AGENT_SAMPLING_RANGES.presencePenalty[0]}
			max={AGENT_SAMPLING_RANGES.presencePenalty[1]}
			step={0.1}
			integer={false}
			precision={2}
			value={editedAgent.sampling.presencePenalty}
			onChange={(value) => patchSampling('presencePenalty', value)}
		/>
	</section>
</div>

<style>
	.agent-editor {
		display: flex;
		flex-direction: column;
		gap: 0.9rem;
	}

	.agent-editor__picker {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		flex-wrap: wrap;
	}

	.agent-editor__actions {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		margin-left: auto;
	}

	.agent-editor__action {
		all: unset;
		display: inline-flex;
		align-items: center;
		gap: 0.25rem;
		padding: 0.25rem 0.5rem;
		border-radius: var(--radius-md);
		border: 1px solid rgba(255, 255, 255, 0.12);
		font-size: 0.72rem;
		color: rgba(255, 255, 255, 0.72);
		cursor: pointer;
		transition:
			color 0.15s,
			border-color 0.15s;
	}

	.agent-editor__action:hover:not(:disabled) {
		color: var(--primary-color);
		border-color: color-mix(in srgb, var(--primary-color) 45%, transparent);
	}

	.agent-editor__action:disabled {
		opacity: 0.35;
		cursor: default;
	}

	.agent-editor__action--use {
		color: var(--primary-color);
		border-color: color-mix(in srgb, var(--primary-color) 45%, transparent);
	}

	.agent-editor__active-badge {
		font-size: 0.68rem;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--primary-color);
		opacity: 0.75;
	}

	.agent-editor__title {
		margin: 0.6rem 0 0;
		font-size: 0.82rem;
		font-weight: 600;
		color: var(--primary-color);
		opacity: 0.9;
	}

	.agent-editor__block {
		display: flex;
		flex-direction: column;
		gap: 0.6rem;
	}

	.agent-editor__heading {
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
	}

	.agent-editor__label {
		font-size: 0.82rem;
		font-weight: 600;
		opacity: 0.9;
	}

	.agent-editor__hint {
		margin: 0;
		font-size: 0.72rem;
		opacity: 0.5;
	}

	.agent-editor__reset {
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

	.agent-editor__reset:hover {
		opacity: 1;
	}

	.agent-editor__tools {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 0.35rem 1.5rem;
	}

	.agent-editor__tools-options {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
	}

	@container (max-width: 600px) {
		.agent-editor__tools {
			grid-template-columns: 1fr;
		}
	}
</style>
