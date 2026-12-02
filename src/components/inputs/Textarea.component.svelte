<script lang="ts">
	import Label from './Label.component.svelte';

	interface Props {
		id?: string;
		value?: string;
		placeholder?: string;
		disabled?: boolean;
		rows?: number;
		label?: string;
		labelPosition?: 'top' | 'inline';
		onChange?: (value: string) => void;
		onEnter?: (value: string) => void;
		autofocus?: boolean;
	}

	let {
		id,
		value = $bindable(''),
		placeholder = '',
		disabled = false,
		rows = 1,
		label,
		labelPosition = 'top',
		onChange,
		onEnter,
		autofocus = false
	}: Props = $props();

	function handleInput(event: Event) {
		const target = event.target as HTMLTextAreaElement;
		const newValue = target.value;
		value = newValue;

		if (onChange) {
			onChange(newValue);
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter') {
			event.preventDefault();
			if (onEnter) {
				onEnter(value);
			}
		}
	}
</script>

{#if label}
	<Label text={label} position={labelPosition}>
		<textarea
			{id}
			class="text-input"
			{rows}
			bind:value
			{placeholder}
			{disabled}
			oninput={handleInput}
			onkeydown={handleKeydown}
		></textarea>
	</Label>
{:else}
	<textarea {id} class="text-input" {rows} bind:value {placeholder} {disabled} oninput={handleInput}
	></textarea>
{/if}

<style>
	.text-input {
		box-sizing: border-box;
		outline: none;
		border-radius: var(--radius-md);
		background: transparent;
		box-shadow: inset 0 12px 14px rgba(var(--primary-color), 0.5);
		border: 1px solid rgba(255, 255, 255, 0.1);
		padding: 1rem;
		width: 100%;
		color: inherit;
		font-size: 1rem;
		font-family: inherit;
		resize: vertical;
		field-sizing: content;
		min-height: 60px; /* altura inicial */
		max-height: 350px; /* límite de crecimiento */
		overflow-y: auto; /* scrollbar al superar el máximo */
	}

	.text-input::placeholder {
		color: #595959;
	}

	.text-input:focus {
		box-shadow: inset 0 -1px 2px 0px var(--primary-color);
		transition: all 0.3s ease;
	}

	.text-input:disabled {
		opacity: 0.6;
		cursor: not-allowed;
	}
</style>
