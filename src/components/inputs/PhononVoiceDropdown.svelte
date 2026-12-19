<script lang="ts">
	import { ttsState } from '@/stores/ttsStore.svelte';
	import SearchDropdown from './SearchDropdown.component.svelte';
	import { buildPhononVoiceOptions, type PhononVoiceOption } from '@/components/modals/voices';

	interface Props {
		id?: string;
		label?: string;
		value?: string;
		disabled?: boolean;
		onChange?: (value: string) => void;
	}

	let { id, label = 'Voice', value = $bindable(''), disabled = false, onChange }: Props = $props();

	const options = $derived(buildPhononVoiceOptions(ttsState.phononVoices));
	const selected = $derived(options.find((option) => option.value === value) ?? null);

	function localeLabel(locale: string): string {
		return locale.toUpperCase().replace('-', ' ');
	}

	function traits(option: PhononVoiceOption): string {
		if (!option.voice) return '';
		return [option.voice.gender, option.voice.age].filter(Boolean).join(' · ');
	}
</script>

{#snippet voiceOption(option: PhononVoiceOption)}
	<span class="voice-option">
		<span class="voice-option-main">
			{#if option.available}
				<span class="voice-check" aria-label="Available in checkpoint">✓</span>
			{/if}
			<span class="voice-option-name">{option.label}</span>
			{#if option.voice}
				<span class="voice-meta">{localeLabel(option.voice.locale)}</span>
				{#if traits(option)}
					<span class="voice-meta">{traits(option)}</span>
				{/if}
			{/if}
		</span>
		{#if option.voice}
			<span class="voice-option-description">{option.description}</span>
			<span class="voice-option-id">{option.value}</span>
		{:else}
			<span class="voice-option-description">{option.description}</span>
		{/if}
		{#if !option.available}
			<span class="voice-option-missing">Not in checkpoint</span>
		{/if}
	</span>
{/snippet}

{#snippet voiceTrigger({ open }: { open: boolean })}
	<span class="voice-trigger-label">
		{#if selected?.available}
			<span class="voice-check" aria-label="Available in checkpoint">✓</span>
		{/if}
		<span class="voice-trigger-name">{selected?.label ?? 'Select voice...'}</span>
		{#if selected?.voice}
			<span class="voice-meta">{localeLabel(selected.voice.locale)}</span>
		{/if}
	</span>
	<span class="voice-chevron" class:open>▾</span>
{/snippet}

<SearchDropdown
	{id}
	{label}
	{value}
	{disabled}
	capitalize={false}
	{options}
	wrapDescriptions={true}
	option={voiceOption}
	trigger={voiceTrigger}
	onChange={(next) => onChange?.(next)}
/>

<style>
	.voice-option {
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 0.15rem;
		width: 100%;
	}

	.voice-option-main,
	.voice-trigger-label {
		display: flex;
		align-items: center;
		gap: 0.35rem;
		max-width: 100%;
		min-width: 0;
	}

	.voice-trigger-label {
		flex: 1;
	}

	.voice-option-name,
	.voice-trigger-name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.voice-check {
		flex-shrink: 0;
		color: var(--primary-color);
		font-weight: 700;
	}

	.voice-meta {
		flex-shrink: 0;
		font-size: 0.7rem;
		opacity: 0.5;
		white-space: nowrap;
	}

	.voice-option-description {
		max-width: 100%;
		font-size: 0.8rem;
		line-height: 1.35;
		opacity: 0.5;
	}

	.voice-option-id {
		font-size: 0.7rem;
		opacity: 0.35;
	}

	.voice-option-missing {
		font-size: 0.7rem;
		opacity: 0.55;
	}

	.voice-chevron {
		flex-shrink: 0;
		font-size: 0.75rem;
		transition: transform 0.2s ease;
	}

	.voice-chevron.open {
		transform: rotate(180deg);
	}
</style>
