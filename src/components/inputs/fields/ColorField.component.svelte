<script lang="ts">
	import FieldBase from './FieldBase.component.svelte';

	interface Props {
		label: string;
		value?: string;
		tooltip?: string;
		helper?: string;
		error?: string;
		labelPosition?: 'top' | 'inline';
		id?: string;
		onChange?: (value: string) => void;
	}

	let {
		label,
		value = $bindable('#fae4c0'),
		tooltip,
		helper,
		error,
		labelPosition = 'top',
		id,
		onChange
	}: Props = $props();

	const uid = $props.id();
	const fieldId = $derived(id ?? uid);

	function handleInput(event: Event) {
		value = (event.target as HTMLInputElement).value;
		onChange?.(value);
	}
</script>

<FieldBase {label} {labelPosition} {tooltip} {helper} {error} id={fieldId}>
	<div class="color-control">
		<input id={fieldId} class="color-input" type="color" {value} oninput={handleInput} />
		<span class="color-value">{value.toUpperCase()}</span>
	</div>
</FieldBase>

<style>
	.color-control {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.color-input {
		width: var(--field-height, 38px);
		height: var(--field-height, 38px);
		padding: 0;
		border: 1px solid color-mix(in srgb, var(--primary-color) 40%, transparent);
		border-radius: var(--radius-md);
		background: none;
		cursor: pointer;
		flex-shrink: 0;
	}

	.color-input::-webkit-color-swatch-wrapper {
		padding: 3px;
	}

	.color-input::-webkit-color-swatch {
		border: none;
		border-radius: calc(var(--radius-md) - 2px);
	}

	.color-value {
		font-family: var(--font-secondary);
		font-size: 0.75rem;
		color: rgba(255, 255, 255, 0.6);
	}
</style>
