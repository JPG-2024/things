<script lang="ts">
	interface Props {
		message: string;
		loading?: boolean;
		onclick?: () => void;
		fillHeight?: boolean;
	}

	let { message, loading = false, onclick = undefined, fillHeight = false }: Props = $props();
</script>

<div class="empty-card" class:empty-card--fill={fillHeight}>
	{#if !loading}
		{#if onclick}
			<button type="button" class="empty-card__pill empty-card__pill--action" {onclick}>
				{message}
			</button>
		{:else}
			<div class="empty-card__pill">{message}</div>
		{/if}
	{/if}
</div>

<style>
	.empty-card {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		padding: 3rem 0;
	}

	.empty-card--fill {
		height: 50vh;
		padding: 0;
	}

	.empty-card__pill {
		border: 2px dashed var(--bg-color);
		border-radius: var(--radius-md);
		padding: 7px 20px;
		font-family: var(--font-secondary);
		color: var(--primary-color);
		font-weight: bold;
		font-size: 0.88rem;
		line-height: 1.2;
	}

	.empty-card__pill--action {
		background: transparent;
		cursor: pointer;
		opacity: 0.6;
		transition: opacity 0.15s;
	}

	.empty-card__pill--action:hover {
		opacity: 1;
	}
</style>
