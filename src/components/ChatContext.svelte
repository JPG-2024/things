<script lang="ts">
	import Icon from '@/components/Icon.svelte';

	type Props = {
		label: string;
		icon?: string;
		detail?: string;
		title?: string;
		onClick: () => void;
	};

	let { label, icon = 'ClipboardList', detail, title, onClick }: Props = $props();

	const accessibleTitle = $derived(title ?? `${label} context`);
</script>

<button
	type="button"
	class="chat-context"
	title={accessibleTitle}
	aria-label={`View ${label} context`}
	onclick={onClick}
>
	<Icon name={icon} size={12} aria-hidden="true" />
	<span class="chat-context__label">{label}</span>
	{#if detail}
		<span class="chat-context__detail">· {detail}</span>
	{/if}
</button>

<style>
	.chat-context {
		all: unset;
		display: inline-flex;
		align-items: center;
		gap: 0.35rem;
		margin-bottom: 0.4rem;
		padding: 0.15rem 0.55rem;
		border-radius: var(--radius-lg);
		border: 1px solid color-mix(in srgb, var(--primary-color) 40%, transparent);
		color: var(--primary-color);
		font-size: 0.65rem;
		line-height: 1.2;
		white-space: nowrap;
		cursor: pointer;
		opacity: 0.85;
		transition: opacity 0.15s;
	}

	.chat-context:hover {
		opacity: 1;
	}

	.chat-context__detail {
		opacity: 0.6;
	}
</style>
