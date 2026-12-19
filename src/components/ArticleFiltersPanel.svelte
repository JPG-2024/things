<script lang="ts">
	import { fade } from 'svelte/transition';
	import { cubicIn, cubicOut } from 'svelte/easing';
	import { openProfile } from '@/lib/utils/url';
	import EntityBar from '@/components/EntityBar.svelte';
	import type { EntityBarItem } from '@/components/EntityBar.svelte';
	import {
		viewState,
		articleFilters,
		MIN_FILTER_SEARCH_CHARS,
		type ArticleFilterEntry,
		type ArticleFilterKind
	} from '@/stores/viewStore.svelte';
	import { getProfiles, type ArticleProfile } from '@/stores/webStore';

	interface FilterSection {
		kind: ArticleFilterKind;
		items: EntityBarItem[];
		/** Text-only rows (categories) use vertical dividers between items. */
		separators?: boolean;
	}

	let profiles = $state<ArticleProfile[]>([]);
	let domains = $state<ArticleProfile[]>([]);

	/** Profile/domain sections only render (and fetch) once the typed draft
	 * reaches the min search length; below it the panel is categories-only. */
	const canShowEntities = $derived(
		viewState.unifiedFilterDraft.trim().length >= MIN_FILTER_SEARCH_CHARS
	);

	// Full lists (no paging): getProfiles without offset/limit returns every
	// entity of the requested kind; categories come from the page-level state.
	// One fetch per open: the flag stops the effect from refetching on every
	// keystroke past the threshold, and the panel remounts on each open, so
	// each open refreshes once the lists qualify.
	let fetched = false;
	$effect(() => {
		if (!canShowEntities || fetched) return;
		fetched = true;
		void Promise.all([getProfiles({ kind: 'profile' }), getProfiles({ kind: 'domain' })]).then(
			([profileItems, domainItems]) => {
				profiles = profileItems;
				domains = domainItems;
			}
		);
	});

	/**
	 * Entries a facet section should render. Selected entries always stay visible
	 * so they can be deselected; a typed term adds the entities that match it.
	 * With an empty term, profile/domain sections collapse to just the selection,
	 * which keeps the panel from dumping the full entity lists. Categories opt
	 * into `showAllWhenEmpty` so they remain the browseable facet.
	 */
	function sectionItems(
		entities: EntityBarItem[],
		kind: ArticleFilterKind,
		query: string,
		showAllWhenEmpty: boolean
	): EntityBarItem[] {
		const active: ArticleFilterEntry[] = articleFilters.entries(kind);
		const activeIds = new Set(active.map((entry) => entry.id));
		const items = entities.filter(
			(item) =>
				activeIds.has(item.id) ||
				(query ? item.name.toLowerCase().includes(query) : showAllWhenEmpty)
		);
		// Selected entities missing from the fetched list (stale cache) still
		// render so the selection is never invisible.
		const visibleIds = new Set(items.map((item) => item.id));
		for (const entry of active) {
			if (!visibleIds.has(entry.id)) {
				items.push({ id: entry.id, name: entry.name, profilePictureSrc: null });
			}
		}
		return items;
	}

	// Narrowed by the search draft: typing filters the panel lists in live,
	// while the applied filter (committed on Enter) drives the rest of the
	// page. Below the min search length only categories render; the fetched
	// profile/domain lists join the section once the threshold is crossed.
	const sections = $derived.by<{ categories: FilterSection; entities: FilterSection[] }>(() => {
		const query = viewState.unifiedFilterDraft.trim().toLowerCase();
		const categories: FilterSection = {
			kind: 'categories',
			separators: true,
			// Categories have no picture: EntityBar falls back to EmojiString.
			items: sectionItems(
				viewState.categories.map((category) => ({
					id: category.id,
					name: category.name,
					profilePictureSrc: null
				})),
				'categories',
				query,
				true
			)
		};
		const entities = canShowEntities
			? [
					{
						kind: 'profiles' as const,
						items: sectionItems(
							profiles.map((profile) => ({
								id: profile.id,
								name: profile.name,
								profilePictureSrc: profile.profilePictureSrc ?? null
							})),
							'profiles',
							query,
							false
						)
					},
					{
						kind: 'domains' as const,
						items: sectionItems(
							domains.map((domain) => ({
								id: domain.id,
								name: domain.name,
								profilePictureSrc: domain.profilePictureSrc ?? null
							})),
							'domains',
							query,
							false
						)
					}
				]
			: [];
		return { categories, entities };
	});

	function handleSelect(section: FilterSection, item: EntityBarItem) {
		if (section.kind === 'categories') {
			articleFilters.toggleSingle('categories', item.id, item.name);
			viewState.clearUnifiedFilter();
			return;
		}
		void openProfile(item.id);
	}
</script>

{#snippet sectionBar(section: FilterSection)}
	{#if section.items.length > 0}
		<div class="filter-section">
			<div class="entity-bar-container">
				<EntityBar
					items={section.items}
					activeIds={articleFilters.ids(section.kind)}
					separators={section.separators ?? false}
					onSelect={(item) => handleSelect(section, item)}
				/>
			</div>
		</div>
	{/if}
{/snippet}

<div
	class="filter-panel"
	in:fade={{ duration: 200, easing: cubicIn }}
	out:fade={{ duration: 300, easing: cubicOut }}
>
	<div class="filter-half filter-half--categories">
		{@render sectionBar(sections.categories)}
	</div>
	<div class="filter-half filter-half--entities">
		{#each sections.entities as section (section.kind)}
			{@render sectionBar(section)}
		{/each}
	</div>
</div>

<style>
	.filter-panel {
		display: grid;
		grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
		box-sizing: border-box;
		height: 100%;
		min-height: 0;
	}

	.filter-half {
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
		min-height: 0;
		overflow-y: auto;
		padding: 1rem;
		box-sizing: border-box;
	}

	.filter-half--categories {
		border-bottom: 1px solid rgba(255, 255, 255, 0.08);
	}

	.filter-section {
		min-width: 0;
	}

	.entity-bar-container {
		padding-inline: 0.25rem;
	}
</style>
