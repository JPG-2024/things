<script lang="ts">
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { getCategories, saveCategory } from '@/stores/webStore';
	import { slugifyCategoryId } from '@/lib/utils/categories';
	import { textDropTarget } from '@/lib/actions/textDropTarget';
	import CategoryItem from './CategoryItem.svelte';
	import Icon from './Icon.svelte';
	import RevealText from './RevealText.svelte';
	import SearchDropdown from './inputs/SearchDropdown.component.svelte';

	interface Props {
		/** Currently selected category ids. Seeded into the pills on change. */
		value?: string[];
		/** Fires with the full next selection; persisting is the caller's job. */
		onChange?: (ids: string[]) => void;
		/** Extra control rendered inside every pill, after its label. */
		pillActions?: Snippet<[id: string]>;
		/** Extra controls rendered at the end of the pills row (before search). */
		trailingActions?: Snippet;
		/** Accepts dropped text on every pill. */
		onDropText?: (categoryId: string, text: string) => void | Promise<void>;
		/** Per-pill reveal animation counters (drop feedback). */
		pillRepaint?: Record<string, number>;
	}

	let {
		value = [],
		onChange,
		pillActions,
		trailingActions,
		onDropText,
		pillRepaint = {}
	}: Props = $props();

	function dropHandlerFor(id: string) {
		if (!onDropText) return undefined;
		return (text: string) => onDropText(id, text);
	}

	let selectedIds = $state<string[]>([]);
	let searchValue = $state('');
	let seededKey = '';

	const options = $derived(
		viewState.categories
			.filter((category) => !selectedIds.includes(category.id))
			.map((category) => ({
				label: category.name,
				value: category.id,
				description: category.description ?? undefined
			}))
	);

	function categoryLabel(id: string): string {
		return viewState.categories.find((category) => category.id === id)?.name ?? id;
	}

	async function loadCategories() {
		viewState.categories = await getCategories();
	}

	function dedupeIds(ids: string[]): string[] {
		return ids.filter((id, i, arr) => arr.indexOf(id) === i);
	}

	/** Applies a new selection locally and hands it to the caller. */
	function commit(nextIds: string[]) {
		selectedIds = dedupeIds(nextIds);
		onChange?.(selectedIds);
	}

	async function handleSelect(option: { value: string }) {
		searchValue = '';
		if (selectedIds.includes(option.value)) return;
		commit([...selectedIds, option.value]);
	}

	async function handleCreate(query: string) {
		searchValue = '';
		const name = query.trim();
		if (!name) return;

		const id = slugifyCategoryId(name);
		let category = viewState.categories.find((entry) => entry.id === id);
		if (!category) {
			await saveCategory({ id, name });
			await loadCategories();
			category = viewState.categories.find((entry) => entry.id === id);
		}

		const resolvedId = category?.id ?? id;
		if (selectedIds.includes(resolvedId)) return;
		commit([...selectedIds, resolvedId]);
	}

	async function removeId(id: string) {
		commit(selectedIds.filter((entry) => entry !== id));
	}

	$effect(() => {
		const incoming = value ?? [];
		const key = incoming.join('\u0000');
		if (key === seededKey) return;
		seededKey = key;
		selectedIds = [...incoming];
	});

	onMount(() => {
		void loadCategories();
	});
</script>

<div class="category-editor">
	{#if selectedIds.length === 0}
		<span class="category-editor__title">Tags</span>
	{/if}
	{#if trailingActions}{@render trailingActions()}{/if}
	<div class="category-pills">
		{#each selectedIds as id (id)}
			<span
				class="category-pill"
				class:drop-target={Boolean(onDropText)}
				use:textDropTarget={dropHandlerFor(id)}
			>
				<RevealText text={categoryLabel(id)} fontSize="0.7rem" repaint={pillRepaint[id] ?? 0}>
					{#snippet icon()}
						<Icon name="FileDigit" size={13} color="var(--primary-color)" />
					{/snippet}
					{#snippet label()}
						<CategoryItem value={categoryLabel(id)} />
					{/snippet}
				</RevealText>
				{#if pillActions}{@render pillActions(id)}{/if}
				<button
					type="button"
					class="remove-btn"
					onclick={() => removeId(id)}
					aria-label="Remove {categoryLabel(id)}"
				>
					<Icon name="Trash" size={15} />
				</button>
			</span>
		{/each}
		<div class="category-search">
			<SearchDropdown
				bind:value={searchValue}
				{options}
				placeholder="Add category"
				searchPlaceholder="Search or create..."
				allowCreate
				createLabel={(query) => `Create "${query}"`}
				onSelect={handleSelect}
				onCreate={handleCreate}
			>
				{#snippet trigger()}
					<Icon
						name="CirclePlus"
						size={22}
						color="var(--primary-color)"
						tooltipProps={{ content: 'Add category' }}
					/>
				{/snippet}
			</SearchDropdown>
		</div>
	</div>
</div>

<style>
	.category-editor {
		display: flex;
		flex-direction: row;
		align-items: center;
		gap: 0.4rem;
		width: fit-content;
		padding: 0.4rem 1.5rem;
		border: 2px solid var(--gray-700);
		border-radius: var(--radius-lg);
		border-style: dashed;
	}

	.category-editor__title {
		font-size: 0.7rem;
		color: var(--gray-500);
		padding-right: 5px;
	}

	.category-pills {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: center;
		gap: 1.5rem;
	}

	.category-pill {
		display: flex;
		align-items: center;
		gap: 0.25rem;
		min-height: 30px;
		text-transform: capitalize;
		padding: 0.1rem 0.3rem;
		border: 1px dashed transparent;
		border-radius: var(--radius-sm);
		transition:
			background 0.15s,
			border-color 0.15s;
	}

	.category-pill.drop-target:global(.drop-over) {
		background: color-mix(in srgb, var(--primary-color) 18%, transparent);
		border-color: var(--primary-color);
	}

	.remove-btn {
		opacity: 0.5;
		transition: opacity 0.15s;
		cursor: pointer;
		border: none;
		background: none;
		padding: 0 0.2rem;
		color: var(--primary-color);
		line-height: 1;
	}

	.remove-btn:hover {
		opacity: 1;
	}

	.category-search {
		width: auto;
		padding-top: 1px;
	}

	.add-label {
		color: var(--bg-color);
		font-size: 0.85rem;
		line-height: 1;
	}

	.category-search :global(.trigger:hover .add-label) {
		color: white;
	}
</style>
