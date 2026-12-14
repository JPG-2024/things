<script lang="ts" generics="T extends string | number = number">
	import Label from './Label.component.svelte';

	type RangeOption = { label: string; value: T };

	type Props = {
		id: string;
		label?: string;
		labelPosition?: 'top' | 'inline';
		/** Optional "?" icon next to the label. */
		tooltip?: string;
		/** Numeric mode: min/max/step drive the native input. */
		value: T;
		min?: number;
		max?: number;
		step?: number;
		/** Discrete mode: each option is one stop; value/callbacks carry T. */
		values?: readonly RangeOption[];
		/** Render one label per option. Defaults to on in discrete mode. */
		showTicks?: boolean;
		/** Control width. In discrete mode it fits its content unless overridden. */
		width?: string;
		disabled?: boolean;
		format?: (v: T) => string;
		onChange?: (v: T) => void;
		/** Fires once on release (native `change`), not on every drag tick. */
		onCommit?: (v: T) => void;
	};

	let {
		id,
		label,
		labelPosition = 'top',
		tooltip,
		value = $bindable(),
		min = 0,
		max = 100,
		step = 1,
		values,
		showTicks = true,
		width,
		disabled = false,
		format,
		onChange,
		onCommit
	}: Props = $props();

	let options = $derived(values ?? []);
	let discrete = $derived(options.length > 0);
	let resolvedWidth = $derived(width ?? (discrete ? 'fit-content' : undefined));
	let selectedIndex = $derived.by(() => {
		const index = options.findIndex((option) => option.value === value);
		return index === -1 ? 0 : index;
	});

	let displayValue = $derived(
		format
			? format(value)
			: discrete
				? (options[selectedIndex]?.label ?? String(value))
				: typeof value === 'number'
					? value.toFixed(2).replace(/\.?0+$/, '')
					: String(value)
	);

	/** 0-1 progress of the thumb, unitless so CSS can use it in calc() freely. */
	let pct = $derived.by(() => {
		if (discrete) {
			const last = options.length - 1;
			return last === 0 ? 0 : selectedIndex / last;
		}
		const range = max - min;
		if (!Number.isFinite(range) || range === 0) return 0;
		const progress = ((typeof value === 'number' ? value : min) - min) / range;
		return Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
	});

	function readValue(raw: string): T | undefined {
		if (!discrete) {
			const parsed = parseFloat(raw);
			return Number.isFinite(parsed) ? (parsed as T) : undefined;
		}
		return options[Number.parseInt(raw, 10)]?.value;
	}

	function updateFrom(e: Event): T | undefined {
		const next = readValue((e.target as HTMLInputElement).value);
		if (next === undefined) return undefined;
		value = next;
		return next;
	}

	function onInput(e: Event) {
		const next = updateFrom(e);
		if (next !== undefined) onChange?.(next);
	}

	function onChangeEvent(e: Event) {
		const next = updateFrom(e);
		if (next !== undefined) onCommit?.(next);
	}

	function selectOption(option: RangeOption) {
		value = option.value;
		onChange?.(option.value);
		onCommit?.(option.value);
	}
</script>

{#snippet rangeControl()}
	<div class="range-control">
		<div class="range-wrapper" class:disabled style="--pct: {pct}">
			<div class="range-track" aria-hidden="true">
				<div class="range-fill"></div>
			</div>
			<input
				{id}
				type="range"
				min={discrete ? 0 : min}
				max={discrete ? options.length - 1 : max}
				step={discrete ? 1 : step}
				{disabled}
				value={discrete ? selectedIndex : value}
				oninput={onInput}
				onchange={onChangeEvent}
			/>
		</div>
		{#if discrete && showTicks}
			<div class="range-ticks">
				{#each options as option (option.value)}
					<button
						type="button"
						class="range-tick"
						class:range-tick--selected={option.value === value}
						aria-pressed={option.value === value}
						{disabled}
						onclick={() => selectOption(option)}
					>
						{option.label}
					</button>
				{/each}
			</div>
		{/if}
	</div>
{/snippet}

<div class="range-root" class:discrete style:width={resolvedWidth}>
	{#if label}
		<Label
			text={label}
			htmlFor={id}
			position={labelPosition}
			value={displayValue}
			{tooltip}
			stretch={discrete && showTicks}
		>
			{@render rangeControl()}
		</Label>
	{:else}
		{@render rangeControl()}
	{/if}
</div>

<style>
	.range-root {
		min-width: 0;
	}

	.range-root.discrete {
		min-width: 12rem;
	}

	.range-control {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		width: 100%;
		min-width: 0;
	}

	.range-wrapper {
		position: relative;
		width: 100%;
		height: 20px;
		border-radius: 100px;
	}

	/* Outer "beam" that lights up on hover/focus, intensity grows with value. */
	.range-wrapper::before {
		content: '';
		position: absolute;
		inset: -3px;
		border-radius: 100px;

		opacity: 0;
		transition: opacity 150ms ease;
		pointer-events: none;
	}

	.range-wrapper:hover::before,
	.range-wrapper:focus-within::before {
		opacity: 1;
	}

	/* Invisible input stays the interactive surface for drag + keyboard. */
	input[type='range'] {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		margin: 0;
		-webkit-appearance: none;
		appearance: none;
		background: none;
		border: 0;
		padding: 0;
		opacity: 0;
		cursor: grab;
		outline: none;
		touch-action: none;
	}

	input[type='range']:active {
		cursor: grabbing;
	}

	input[type='range']:disabled {
		cursor: not-allowed;
	}

	.range-track {
		position: absolute;
		inset: 0;
		border-radius: 100px;
		background: hsl(0 0% 8%);

		pointer-events: none;
	}

	.range-fill {
		position: absolute;
		top: 1px;
		bottom: 1px;
		left: 1px;
		/* Termina en el centro del thumb: visible (~7px) aun en el mínimo. */
		width: calc(var(--pct) * (100% - 20px) + 20px);
		border-radius: 100px;
		background: linear-gradient(
			90deg,
			var(--gray-800) 50%,
			color-mix(in srgb, var(--bg-color) 20%, transparent),
			color-mix(in srgb, var(--bg-color) 10%, var(--bg-color))
		);

		transition:
			width 0.1s ease,
			box-shadow 0.1s ease;
	}

	.range-thumb {
		position: absolute;
		top: 50%;
		left: calc(var(--pct) * (100% - 20px) + 8px);
		translate: -50% -50%;
		width: 20px;
		aspect-ratio: 1;
		border-radius: 50%;

		display: grid;
		place-items: center;
	}

	/* The "eye" in the middle of the knob: brighter and bigger glow with value. */
	/* 	.range-thumb::after {
		background: var(--bg-color);
		content: '';
		position: absolute;
		width: 26%;
		aspect-ratio: 1;
		border-radius: 50%;
	} */

	.range-wrapper.disabled .range-fill {
		background: rgba(255, 255, 255, 0.08);
		box-shadow: none;
	}

	.range-wrapper.disabled .range-thumb {
		background: hsl(0 0% 22%);
	}

	.range-wrapper.disabled .range-thumb::after {
		background: hsl(0 0% 40%);
		box-shadow: none;
	}

	.range-ticks {
		display: flex;
		justify-content: space-between;
		gap: 0.15rem;
		width: 100%;
	}

	.range-tick {
		all: unset;
		cursor: pointer;
		font-family: var(--font-secondary);
		font-size: 0.6rem;
		line-height: 1.2;
		color: rgba(255, 255, 255, 0.45);
		text-align: center;
		white-space: nowrap;
		transition: color 0.15s;
	}

	.range-tick:hover {
		color: rgba(255, 255, 255, 0.85);
	}

	.range-tick--selected {
		color: var(--primary-color);
	}

	.range-tick:disabled {
		cursor: not-allowed;
		opacity: 0.5;
	}
</style>
