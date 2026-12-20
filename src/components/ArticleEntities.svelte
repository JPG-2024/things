<script lang="ts">
	import type { AnalysisEntity } from '@/types/articleAnalysis.types';

	interface Props {
		entities: AnalysisEntity[];
	}

	let { entities }: Props = $props();

	function handleDragStart(event: DragEvent, entity: AnalysisEntity) {
		if (!event.dataTransfer) return;
		event.dataTransfer.setData('text/plain', entity.name);
		event.dataTransfer.effectAllowed = 'copy';
	}
</script>

<ul class="entity-list">
	{#each entities as entity (`${entity.type}:${entity.name}`)}
		<li
			class="entity-chip"
			data-type={entity.type}
			draggable="true"
			ondragstart={(event) => handleDragStart(event, entity)}
		>
			<span class="entity-name">{entity.name}</span>
			<span class="entity-type">{entity.type}</span>
		</li>
	{/each}
</ul>

<style>
	.entity-list {
		display: flex;
		flex-wrap: wrap;
		gap: 0.5rem;
		align-items: center;
		margin: 0;
		padding: 0;
		list-style: none;
	}

	.entity-chip {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
		/* 		border: 1px solid color-mix(in srgb, var(--bg-color) 35%, transparent);
		border-radius: var(--radius-sm); */
		padding: 0.25rem 0.5rem;
		font-size: 0.8rem;
		line-height: 1.3;
		cursor: grab;
		user-select: none;
	}

	.entity-chip:active {
		cursor: grabbing;
	}

	.entity-name {
		font-weight: 600;
	}

	.entity-type {
		opacity: 0.55;
		font-size: 0.6rem;
		letter-spacing: 0.04em;
	}
</style>
