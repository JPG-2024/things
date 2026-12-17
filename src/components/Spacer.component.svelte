<script lang="ts">
	import type { Snippet } from 'svelte';
	import Icon from '@/components/Icon.svelte';
	import LuminousText from '@/components/LuminousText.svelte';
	import { slide } from 'svelte/transition';

	type Props = {
		size?: number | string;
		title?: string;
		titleSlot?: Snippet;
		icon?: string;
		defaultOpen?: boolean;
		opened?: boolean;
		forcedClosed?: boolean;
		showOnlyContent?: boolean;
		/** Rendered in place of `children` while the accordion is closed. */
		collapsedSlot?: Snippet;
		/** Rendered on the right side of the accordion header. */
		actionsSlot?: Snippet;
		children?: Snippet;
	};

	let {
		size = 5,
		title,
		titleSlot,
		icon,
		defaultOpen = false,
		opened = $bindable(),
		forcedClosed = false,
		showOnlyContent = false,
		collapsedSlot,
		actionsSlot,
		children
	}: Props = $props();

	let open = $state(opened ?? defaultOpen);
	let resolvedSize = $derived(typeof size === 'number' ? `${size}px` : size);
	let effectiveOpen = $derived(forcedClosed ? false : open);

	$effect(() => {
		if (opened !== undefined) {
			open = opened;
		}
	});

	function toggle() {
		if (!forcedClosed) {
			open = !open;
			opened = open;
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			toggle();
		}
	}
</script>

{#if showOnlyContent}
	<div class="spacer" style="padding-top: {resolvedSize}">
		{@render children?.()}
	</div>
{:else if titleSlot}
	<div class="spacer-accordion">
		<div class="spacer-header-row">
			<button class="spacer-header" onclick={toggle}>
				<span class="collapse-icon">
					<Icon
						name="ChevronRight"
						size={20}
						class="chevron"
						style={open
							? 'transform: rotate(90deg); transition: transform 0.2s'
							: 'transition: transform 0.2s'}
					/>
				</span>
				{#if icon}
					<Icon name={icon} size={16} />
				{/if}
				{@render titleSlot()}
			</button>
			{#if actionsSlot}
				<div class="spacer-header-actions">
					{@render actionsSlot()}
				</div>
			{/if}
		</div>
		{#if effectiveOpen}
			<div class="spacer-content" transition:slide={{ axis: 'y', duration: 100 }}>
				{@render children?.()}
			</div>
		{:else if collapsedSlot}
			<div class="spacer-content spacer-collapsed" transition:slide={{ axis: 'y', duration: 100 }}>
				{@render collapsedSlot()}
			</div>
		{/if}
	</div>
{:else if title}
	<div class="spacer-accordion spacer-accordion-centered">
		<div
			class="spacer-header-centered"
			role="button"
			tabindex="0"
			onclick={toggle}
			onkeydown={handleKeydown}
		>
			{#if icon}
				<Icon name={icon} size={16} />
			{/if}
			<LuminousText mode="off">
				{title}
			</LuminousText>
			<span class="collapse-icon">
				<Icon
					name="ChevronRight"
					size={14}
					class="chevron"
					style={open
						? 'transform: rotate(90deg); transition: transform 0.2s'
						: 'transition: transform 0.2s'}
				/>
			</span>
			<span class="separator-line"></span>
		</div>
		{#if effectiveOpen}
			<div class="spacer-content" transition:slide={{ axis: 'y', duration: 100 }}>
				{@render children?.()}
			</div>
		{:else if collapsedSlot}
			<div class="spacer-content spacer-collapsed" transition:slide={{ axis: 'y', duration: 100 }}>
				{@render collapsedSlot()}
			</div>
		{/if}
	</div>
{:else}
	<div class="spacer" style="height: {resolvedSize}"></div>
{/if}

<style>
	.spacer {
		width: 100%;
		flex-shrink: 0;
	}

	.spacer-accordion {
		display: flex;
		flex-direction: column;
		width: 100%;
	}

	.spacer-header-row {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 1rem;
		width: 100%;
	}

	.spacer-header-actions {
		display: flex;
		align-items: center;
		gap: 1rem;
		padding-inline: 1rem;
	}

	.spacer-header-centered {
		display: flex;
		align-items: center;
		gap: 0.5rem;
		cursor: pointer;
		width: 100%;
		outline: none;
	}

	.separator-line {
		flex: 1;
		height: 2px;
		background: var(--gray-800);
	}

	.spacer-header-centered > .separator-line:first-child {
		flex: 0 0 0.33rem;
	}

	.spacer-header {
		display: flex;
		align-items: center;
		gap: 0.4rem;
		background: none;
		border: none;
		padding: 0.25rem 0;
		cursor: pointer;
		width: max-content;
		color: white;
	}

	.spacer-header :global(.chevron) {
		transition: transform 0.2s;
	}

	.spacer-header :global(.chevron.open) {
		transform: rotate(90deg);
	}

	.collapse-icon {
		opacity: 0.5;
	}

	.spacer-content {
		width: 100%;
		padding: 2rem 0;
	}

	.spacer-collapsed {
		padding: 0.5rem 0;
	}
</style>
