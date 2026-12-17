<script lang="ts">
	import { goto } from '$app/navigation';
	import { onDestroy, type Snippet } from 'svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';
	import EmptyCard from '@/components/EmptyCard.svelte';
	import LoadMoreSentinel from '@/components/LoadMoreSentinel.svelte';
	import Tabs from '@/components/Tabs.svelte';
	import ToggleIcon from '@/components/ToggleIcon.svelte';
	import {
		viewState,
		MASONRY_PRESETS,
		MASONRY_PRESET_ICONS,
		MASONRY_PRESET_LABELS
	} from '@/stores/viewStore.svelte';
	import type { LayoutKey, RawSearchMatch } from '@/stores/viewStore.svelte';
	import type { ArticleRecord } from '@/stores/webStore';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { urlRouter } from '@/lib/urlRouter/urlRouter';
	import { openProfile } from '@/lib/utils/url';
	import { enterLeave } from '@/lib/utils/itemTransitions';
	import type { ItemTransition, ItemTransitionOptions } from '@/lib/utils/itemTransitions';
	import ArticleListRow from '@/components/ArticleList/ArticleListRow.svelte';
	import ArticleListGrid from '@/components/ArticleList/ArticleListGrid.svelte';
	import {
		buildArticleGridCells,
		type ProfileStackCell,
		type RenderedCell
	} from '@/lib/utils/articleGridCells';

	interface Props {
		items: ArticleRecord[];
		/**
		 * Enables grouping articles into per-profile stack cells and exposes the
		 * `Alt+G` toggle. Off by default; pages that opt in (articles tab,
		 * category page) share the global `viewState.groupArticlesByProfile`.
		 */
		groupable?: boolean;
		keyOf?: (item: ArticleRecord) => string;
		itemTransition?: ItemTransition;
		matchOf?: (article: ArticleRecord) => RawSearchMatch | null;
		onArticleClick?: (article: ArticleRecord) => void | Promise<void>;
		headerLeft?: Snippet<[]>;
		/**
		 * Pins the layout to a preset key (e.g. `row` for search results)
		 * without touching the shared preset index. The rail hides its preset
		 * tabs while pinned, since the layout cannot be switched.
		 */
		presetOverride?: LayoutKey;
		emptyMessage?: string;
		loading?: boolean;
		hasMore?: boolean;
		onLoadMore?: () => void | Promise<void>;
		/**
		 * Captures waiting for their card to appear in `items`. Rendered as
		 * leading skeleton cells; the caller owns the in-flight tracking.
		 */
		placeholderUrls?: string[];
	}

	let {
		items,
		groupable = false,
		keyOf = (item: ArticleRecord) => item.url ?? '',
		itemTransition,
		matchOf = undefined,
		onArticleClick = undefined,
		headerLeft,
		presetOverride = undefined,
		emptyMessage = 'No articles',
		loading = false,
		hasMore = false,
		onLoadMore = undefined,
		placeholderUrls = undefined
	}: Props = $props();

	// Vertical rail owning the preset switcher. Tab ids carry the preset index
	// so duplicate `key`s in MASONRY_PRESETS can never collide; the store stays
	// the single source of truth (the Alt+ArrowUp/Down hotkeys below stay in sync).
	const presetTabs = MASONRY_PRESETS.map((preset, index) => ({
		id: `preset-${index}`,
		label: MASONRY_PRESET_LABELS[preset.key] ?? preset.key,
		icon: MASONRY_PRESET_ICONS[preset.key]
	}));

	// Local mirror for bind:activeTab; the effect keeps it aligned when the
	// preset index changes programmatically (hotkeys). Same pattern as
	// ProfileList for upcoming writable-$derived refactors.
	// eslint-disable-next-line svelte/prefer-writable-derived
	let activePresetTab = $state(`preset-${viewState.masonryArticlesPresetIndex}`);
	$effect(() => {
		activePresetTab = `preset-${viewState.masonryArticlesPresetIndex}`;
	});

	function handleTabChange(tabId: string) {
		const index = Number(tabId.replace('preset-', ''));
		if (Number.isInteger(index) && index >= 0 && index < MASONRY_PRESETS.length) {
			viewState.masonryArticlesPresetIndex = index;
		}
	}

	// Layout derivation, formerly owned by MasonryGrid. A caller may pin a
	// layout (search results force `row`) without mutating the shared preset
	// index; otherwise the store's preset decides. The list only has two
	// container shapes: a plain column of rows, and a wrapping flex row of
	// fixed-size thumbnail cards for every grid preset.
	const activePreset = $derived(
		presetOverride
			? MASONRY_PRESETS.find((preset) => preset.key === presetOverride)
			: viewState.masonryPreset
	);
	const isRowMode = $derived(activePreset?.key === 'row');

	// The only-favorites view gets its own empty copy: the caller's message
	// ("No articles", "No music articles") would be a lie when the toggle is
	// what emptied the list.
	const effectiveEmptyMessage = $derived(viewState.onlyFavorites ? 'No favorites' : emptyMessage);

	// Alt+ArrowDown/Alt+ArrowUp step through MASONRY_PRESETS, clamped at both
	// ends. Re-homed from MasonryGrid, which this list no longer mounts. The
	// Alt modifier keeps plain arrow keys free for normal page scroll, and the
	// hotkeys stay inert while an overlay is open or the layout is pinned.
	function movePreset(delta: number) {
		if (presetOverride) return;
		const current = viewState.masonryArticlesPresetIndex;
		const next = Math.max(0, Math.min(current + delta, MASONRY_PRESETS.length - 1));
		if (next === current) return;
		viewState.masonryArticlesPresetIndex = next;
	}

	createHotkey(
		'Alt+ArrowDown',
		() => movePreset(1),
		() => ({
			enabled: !viewState.overlayOpen && !presetOverride,
			ignoreInputs: true,
			stopPropagation: true
		})
	);
	createHotkey(
		'Alt+ArrowUp',
		() => movePreset(-1),
		() => ({
			enabled: !viewState.overlayOpen && !presetOverride,
			ignoreInputs: true,
			stopPropagation: true
		})
	);

	function handleArticleClick(article: ArticleRecord) {
		if (onArticleClick) {
			void onArticleClick(article);
			return;
		}
		if (!article.url) return;
		urlRouter(article.url);
		goto(`/youtube/${encodeURIComponent(article.url)}`);
	}

	function handleArticleHoverEnter(article: ArticleRecord) {
		viewState.hoveredArticleUrl = article.url ?? null;
		viewState.hoveredPictureSrc = article.thumbnailSrc ?? null;
	}

	function handleArticleHoverLeave() {
		viewState.hoveredArticleUrl = null;
	}

	// Shift+F flips the only-favorites view. Registered here instead of the
	// global layout so the chord only fires while a list is on screen (and it
	// owns the chord: clear-filters moved to Shift+X).
	createHotkey(
		'Shift+F',
		() => {
			viewState.onlyFavorites = !viewState.onlyFavorites;
		},
		() => ({
			enabled: !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	function handleStackClick(cell: ProfileStackCell) {
		void openProfile(cell.profileId);
	}

	// Stars are persisted through the cache store, which repaints every loaded
	// list (and prunes the only-favorites lists when the toggle turns one off).
	function handleToggleFavorite(article: ArticleRecord) {
		if (!article.url) return;
		void articleCacheStore.setArticleFavorite(article.url, !article.favorite);
	}

	// Alt+G flips profile grouping. Only active when the caller opted in
	// (`groupable`), so the profile/category pages leave it inert.
	createHotkey(
		'G',
		() => {
			viewState.groupArticlesByProfile = !viewState.groupArticlesByProfile;
		},
		() => ({
			enabled: groupable && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	// Only-favorites view (Shift+F / the star rail toggle). Resource-backed
	// callers already query `favorite: true`, so their post-filter is a no-op;
	// this is what narrows the raw-search branch, whose query has no
	// server-side favorite parameter.
	const displayItems = $derived(
		viewState.onlyFavorites ? items.filter((article) => article.favorite === true) : items
	);

	// Grouping is a pure view derivation over the loaded (paginated) articles:
	// later pages merge into existing stacks, and toggling the flag swaps the
	// grid back to the flat article list without refetching. When grouping is
	// off, every article becomes its own cell, keeping the flat lists on the
	// exact previous rendering path.
	const gridItems = $derived<RenderedCell[]>([
		// Skeletons lead the list and bypass both the favorites filter and the
		// grouping pass: they are not articles yet.
		...(placeholderUrls ?? []).map((url) => ({
			kind: 'placeholder' as const,
			key: `pending:${url}`
		})),
		...(groupable && viewState.groupArticlesByProfile
			? buildArticleGridCells(displayItems)
			: displayItems.map((article) => ({
					kind: 'article' as const,
					key: keyOf(article),
					article
				})))
	]);

	// Post-mount mirror of `gridItems`. Svelte suppresses intro transitions for
	// elements present during a component's initial render, so a list that is
	// already populated at mount (cached data, tab switches) would never
	// animate. Starting empty and filling the mirror in an effect makes the
	// keyed {#each} see an add, so items fade/slide in on every mount — the
	// window `tabAnimationStore` documents for tab switches.
	// eslint-disable-next-line svelte/prefer-writable-derived
	let renderedItems = $state<RenderedCell[]>([]);
	$effect(() => {
		renderedItems = gridItems;
	});

	const PAGE_SELECTION_STEP = 2;
	const LOAD_MORE_PREFETCH_DISTANCE = 2;

	let listEl = $state<HTMLDivElement>();
	let activeCellKey = $state<string | null>(null);
	let activeHoverUrl: string | null = null;
	let pendingLoadMore: Promise<void> | null = null;

	function requestLoadMore() {
		if (!hasMore || loading || !onLoadMore || pendingLoadMore !== null) return;
		pendingLoadMore = Promise.resolve()
			.then(() => onLoadMore())
			.catch((error: unknown) => {
				console.error('Load more failed:', error);
			})
			.finally(() => {
				pendingLoadMore = null;
			});
	}

	const navigableCells = $derived(renderedItems.filter((cell) => cell.kind !== 'placeholder'));

	function clearActiveHover() {
		if (activeHoverUrl !== null && viewState.hoveredArticleUrl === activeHoverUrl) {
			viewState.hoveredArticleUrl = null;
			viewState.hoveredPictureSrc = null;
		}
		activeHoverUrl = null;
	}

	function setActiveCell(cell: Exclude<RenderedCell, { kind: 'placeholder' }>) {
		activeCellKey = cell.key;
		if (cell.kind === 'article') {
			const url = cell.article.url ?? null;
			activeHoverUrl = url;
			viewState.hoveredArticleUrl = url;
			viewState.hoveredPictureSrc = cell.article.thumbnailSrc ?? null;
		} else {
			activeHoverUrl = null;
			viewState.hoveredArticleUrl = null;
			viewState.hoveredPictureSrc = null;
		}
	}

	function moveSelection(delta: number) {
		if (!isRowMode || navigableCells.length === 0) return;
		const currentIndex =
			activeCellKey === null ? -1 : navigableCells.findIndex((cell) => cell.key === activeCellKey);
		const nextIndex =
			currentIndex === -1
				? 0
				: Math.max(0, Math.min(currentIndex + delta, navigableCells.length - 1));
		const next = navigableCells[nextIndex];
		if (!next || next.key === activeCellKey) {
			if (delta > 0 && nextIndex >= navigableCells.length - 1) requestLoadMore();
			return;
		}
		setActiveCell(next);
		if (delta > 0 && nextIndex >= navigableCells.length - 1 - LOAD_MORE_PREFETCH_DISTANCE) {
			requestLoadMore();
		}
	}

	function activateActiveCell() {
		if (!isRowMode || activeCellKey === null) return;
		const cell = navigableCells.find((candidate) => candidate.key === activeCellKey);
		if (!cell) return;
		if (cell.kind === 'article') {
			handleArticleClick(cell.article);
		} else {
			handleStackClick(cell);
		}
	}

	createHotkey(
		'ArrowDown',
		() => moveSelection(1),
		() => ({
			enabled: isRowMode && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	createHotkey(
		'ArrowUp',
		() => moveSelection(-1),
		() => ({
			enabled: isRowMode && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	createHotkey(
		'PageDown',
		() => moveSelection(PAGE_SELECTION_STEP),
		() => ({
			enabled: isRowMode && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	createHotkey(
		'PageUp',
		() => moveSelection(-PAGE_SELECTION_STEP),
		() => ({
			enabled: isRowMode && !viewState.overlayOpen,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	createHotkey(
		'Enter',
		() => activateActiveCell(),
		() => ({
			enabled: isRowMode && !viewState.overlayOpen && activeCellKey !== null,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	$effect(() => {
		if (activeCellKey === null) return;
		if (navigableCells.some((cell) => cell.key === activeCellKey)) return;
		clearActiveHover();
		activeCellKey = null;
	});

	$effect(() => {
		const key = activeCellKey;
		if (!key || !listEl) return;
		const element = listEl.querySelector(`[data-cell-key="${CSS.escape(key)}"]`);
		element?.scrollIntoView({ block: 'nearest' });
	});

	onDestroy(() => {
		clearActiveHover();
	});

	// A grouping flip rewrites every cell key (url ↔ profile:<id>), so the keyed
	// {#each} would replay the tab transition across the whole list at once.
	// Suppress both halves of that one swap; mounts from load-more/search still
	// animate. The flag is a plain variable (not reactive): effect.pre sets it
	// before the DOM update and the transitions read it while the cells are
	// created/removed. It cannot be cleared from an effect: the post-mount
	// mirror assigns `renderedItems` in its own effect, so the keyed swap lands
	// a flush *later* than this flip — a macrotask timeout clears the flag only
	// after that swap has been applied (and clears it even when the flip happens
	// with zero items mounted). `lastGrouped` is seeded on the effect's first run
	// instead of at init, so no reactive value is read outside a reactive context.
	let suppressSwap = false;
	let lastGrouped: boolean | undefined = undefined;

	$effect.pre(() => {
		const grouped = groupable && viewState.groupArticlesByProfile;
		if (lastGrouped === undefined) {
			lastGrouped = grouped;
			return;
		}
		if (grouped === lastGrouped) return;
		lastGrouped = grouped;
		suppressSwap = true;
		setTimeout(() => {
			suppressSwap = false;
		}, 0);
	});

	function cellTransition(node: Element, options?: ItemTransitionOptions) {
		if (suppressSwap) return { duration: 0 };
		return (itemTransition ?? enterLeave)(node, options);
	}
</script>

<div class="article-list" bind:this={listEl}>
	<div class="article-list__rail">
		{#if !presetOverride}
			<Tabs
				tabs={presetTabs}
				bind:activeTab={activePresetTab}
				onTabChange={handleTabChange}
				iconSize={22}
				iconOnly
				vertical
			/>
		{/if}
		<!-- Always rendered (unlike Layers below): every ArticleList surface
			     honors the only-favorites view, and it sits above the grouping
			     toggle as the coarser of the two. -->
		<ToggleIcon
			name="Star"
			bind:checked={viewState.onlyFavorites}
			tooltipProps={{ content: 'only favorites {shift+f}' }}
		/>
		{#if groupable}
			<ToggleIcon
				name="Layers"
				bind:checked={viewState.groupArticlesByProfile}
				tooltipProps={{ content: 'group articles by profile (Alt+G)' }}
			/>
		{/if}
	</div>
	<div class="article-list__content">
		{#if headerLeft}
			<div class="article-list__header">
				{@render headerLeft()}
			</div>
		{/if}
		{#if gridItems.length > 0}
			{#if isRowMode}
				<ArticleListRow
					cells={renderedItems}
					{activeCellKey}
					{cellTransition}
					{matchOf}
					onClick={handleArticleClick}
					onHoverEnter={handleArticleHoverEnter}
					onHoverLeave={handleArticleHoverLeave}
					onToggleFavorite={handleToggleFavorite}
					onStackClick={handleStackClick}
				/>
			{:else}
				<ArticleListGrid
					cells={renderedItems}
					{cellTransition}
					{matchOf}
					onClick={handleArticleClick}
					onHoverEnter={handleArticleHoverEnter}
					onHoverLeave={handleArticleHoverLeave}
					onToggleFavorite={handleToggleFavorite}
					onStackClick={handleStackClick}
				/>
			{/if}
			{#if hasMore}
				<LoadMoreSentinel onLoadMore={() => onLoadMore?.()} disabled={loading} />
			{/if}
		{:else if loading}
			<div class="article-list__loading">
				<div class="article-list__spinner"></div>
			</div>
		{:else}
			<EmptyCard message={effectiveEmptyMessage} />
		{/if}
	</div>
</div>

<style>
	.article-list {
		width: 100%;
		position: relative;
		padding-inline: 1rem;
	}

	/* Controls rail sized to its content, pinned near the top-left of the
	 * scrollport so switching presets stays possible while the list scrolls
	 * under it. Float takes it out of the centering math (flex containers
	 * ignore floats, so `__content` keeps its full width) while sticky keeps
	 * it anchored to the nearest scroll container. */
	.article-list__rail {
		position: sticky;
		top: 1rem;
		float: left;
		z-index: 5;
		display: flex;
		flex-direction: column;
		align-items: center;
		gap: 1rem;
		padding: 1rem 0.3rem;
		border-radius: var(--radius-lg);
		width: max-content;
		background: var(--article-toolbar-gradient);
	}

	/* Centered reading column; the rail no longer offsets it because it
	 * floats. The cap keeps row items from stretching edge to edge. */
	.article-list__content {
		min-width: 0;
		max-width: min(var(--article-list-max-width, 80rem), 100%);
		margin-inline: auto;
	}

	.article-list__header {
		display: flex;
		justify-content: flex-end;
		gap: 2rem;
		padding: 0.2rem 2rem;
		width: 100%;
	}

	.article-list__loading {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 200px;
	}

	.article-list__spinner {
		width: 30px;
		height: 30px;
		border: 3px solid rgba(255, 255, 255, 0.2);
		border-top-color: var(--primary-color);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}
</style>
