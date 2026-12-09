<script lang="ts">
	import { LANG_NAMES } from '@/constants';
	import Icon from '@/components/Icon.svelte';
	import SearchDropdown from './SearchDropdown.component.svelte';

	interface Props {
		/** Selected language code; the parent owns the state. */
		value?: string;
		/** In-flight translation: spinner instead of the globe. */
		busy?: boolean;
		/** A translation is applied: the trigger lights up. */
		active?: boolean;
		/** Defaults to the app languages (`LANG_NAMES`). */
		options?: Array<{ label: string; value: string }>;
		onSelect?: (lang: string) => void;
		tooltip?: string;
		size?: number;
		/** `end` opens the panel leftward, for triggers sitting at a right edge. */
		align?: 'start' | 'end';
	}

	let {
		value = $bindable(''),
		busy = false,
		active = false,
		options,
		onSelect,
		tooltip = 'Translate content',
		size = 18,
		align = 'start'
	}: Props = $props();

	const languageOptions = $derived(
		options ?? Object.entries(LANG_NAMES).map(([langValue, label]) => ({ label, value: langValue }))
	);
</script>

<div class="language-dropdown" class:panel-end={align === 'end'}>
	<SearchDropdown
		bind:value
		options={languageOptions}
		capitalize={false}
		placeholder="Language"
		searchPlaceholder="Search language..."
		onSelect={(option) => onSelect?.(option.value)}
	>
		{#snippet trigger()}
			<Icon
				name={busy ? 'LoaderCircle' : 'Languages'}
				{size}
				color={active ? 'var(--primary-color)' : 'var(--gray-200)'}
				class={busy ? 'spin' : undefined}
				tooltipProps={{ content: busy ? 'Translating…' : tooltip }}
			/>
		{/snippet}
	</SearchDropdown>
</div>

<style>
	.language-dropdown {
		display: inline-flex;
	}

	/* The trigger sits at a right edge in `end` mode: open the panel leftward
	 * so it stays inside the content column. */
	.language-dropdown.panel-end :global(.search-dropdown.icon-trigger .panel) {
		left: auto;
		right: 0;
	}

	.language-dropdown :global(.spin) {
		animation: spin 1s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
