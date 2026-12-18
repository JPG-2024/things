<script lang="ts">
	import { invoke } from '@tauri-apps/api/core';
	import Icon from '@/components/Icon.svelte';
	import LuminousText from '@/components/LuminousText.svelte';
	import { readClipboardAndHandle } from '@/lib/utils/clipboard';
	import {
		viewState,
		drawersState,
		voiceSettingsState,
		articleFilters,
		PROFILE_ARTICLE_TABS
	} from '@/stores/viewStore.svelte';
	import type { AiProvider, RawSearchResult } from '@/stores/viewStore.svelte';
	import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
	import type { ProfileArticleTabId } from '@/stores/tabAnimationStore.svelte';
	import { ttsState } from '@/stores/ttsStore.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { scrapStore } from '@/stores/scrapStore.svelte';
	import { loadingStore } from '@/stores/loadingStore.svelte';
	import { selectedArticlesStore } from '@/stores/selectedArticlesStore.svelte';
	import { createHotkey } from '@tanstack/svelte-hotkeys';
	import {
		deleteProfileById,
		getCategories,
		mapArticlesFromRecords,
		searchArticlesByKeywords,
		type WebStoreArticleRecord
	} from '@/stores/webStore';
	import ToggleIcon from '@/components/ToggleIcon.svelte';
	import ClipboardChatIcon from '@/components/ClipboardChatIcon.svelte';
	import { promptState } from '@/stores/promptStore.svelte';
	import Toolbar from '@/components/Toolbar.svelte';
	import ToolbarDivider from '@/components/ToolbarDivider.svelte';
	import { startLlamaHealthPolling } from '@/lib/utils/llamaHealth';
	import { startExternalServicesHealthPolling } from '@/lib/utils/externalServicesHealth';
	import { tooltip } from '@/lib/actions/tooltip';
	import ProfileArticleTabs from '@/components/ProfileArticleTabs.svelte';
	import ArticleFiltersSidebar from '@/components/ArticleFiltersSidebar.svelte';
	import Input from '@/components/inputs/Input.component.svelte';

	// Toolbar auto-hide while scrolling the dashboard: re-enable by restoring
	// the import and adding `use:autoHide={{ scrollContainerId: 'dashboard-content' }}`
	// to the dashboard-toolbar-container div below. The toolbar sits in normal
	// flow (not fixed), so autoHide's translateY/height:0 hide would reflow the
	// dashboard instead of overlaying it — rework needed before re-enabling.
	// import { autoHide } from '@/lib/actions/autoHide';
	import ProfilesTab from './tabs/ProfilesTab.svelte';
	import CategoriesTab from './tabs/CategoriesTab.svelte';
	import ArticlesTab from './tabs/ArticlesTab.svelte';
	import RawTab from './tabs/RawTab.svelte';
	import MusicTab from './tabs/MusicTab.svelte';
	import DomainsTab from './tabs/DomainsTab.svelte';

	let toolbarEl = $state<HTMLDivElement>();
	let searchInput = $state<{ focus: () => void } | null>(null);

	// Focus the page search whenever the filters panel opens (F, icon, typing).
	$effect(() => {
		if (articleFilters.filtersPanelVisible) searchInput?.focus();
	});

	// Manual emptying of the search input rolls back the facets and results it
	// drove. Kept on the input handler (not a draft effect) so programmatic
	// clears, such as clicking a category, do not wipe the selected facet.
	function handleSearchInputChange(value: string) {
		if (value.trim()) return;
		articleFilters.clearAll();
		articleFilters.filtersPanelVisible = false;
	}

	// The global Escape hotkey ignores inputs while the panel is closed, so
	// the search input handles that case itself. With the panel open the global
	// hotkey still owns "clear filters + close" (it does not ignore inputs).
	function handleSearchEscape(event: KeyboardEvent) {
		if (articleFilters.filtersPanelVisible) return;
		event.preventDefault();
		event.stopPropagation();
		if (selectedArticlesStore.selectedUrls.size > 0) {
			selectedArticlesStore.clear();
			return;
		}
		void articleFilters.openFiltersPanel();
	}

	// Run tokens, not render state: they only feed guard comparisons and the
	// cancel invoke, never the template.
	let rawSearchRunSeq = 0;
	let activeRawSearchRunId = 0;

	async function handleRawSearch(pattern: string, force = false) {
		const trimmed = pattern.trim();
		if (trimmed.length < 3) return;
		// Single-flight: the committed filter change re-runs this via the
		// debounced effect ~1 s after the direct call. Skip the re-run when the
		// same pattern already has results on screen; the button passes
		// `force` to refresh. Checking `rawSearchResults` (not just the
		// pattern) lets a cleared search (results = null) run again.
		if (
			!force &&
			trimmed === viewState.rawSearchLastPattern &&
			viewState.rawSearchResults !== null
		) {
			return;
		}
		viewState.rawSearchLastPattern = trimmed;
		viewState.rawSearchLoading = true;
		const runId = ++rawSearchRunSeq;
		activeRawSearchRunId = runId;
		// Per-run id: a stale in-flight run and a fresh one can overlap after a
		// clear, and a fixed id would let the old finish delete the new entry.
		const loadingId = `search:raw-content:${runId}`;
		loadingStore.start(loadingId, {
			source: 'frontend',
			module: 'db',
			label: `raw content: ${trimmed}`,
			message: 'Searching raw content…'
		});
		try {
			const results = await invoke<
				Array<{
					url: string;
					before: string;
					matchText: string;
					after: string;
					article: WebStoreArticleRecord;
				}>
			>('search_raw_content', {
				pattern: trimmed,
				contextChars: viewState.rawSearchContextChars,
				runId
			});

			// One guard covers "superseded" and "cleared": any newer run (or a
			// filter clear) bumps rawSearchRunSeq. The equality check below is
			// defense in depth.
			if (runId !== rawSearchRunSeq) return;
			if (trimmed !== viewState.unifiedFilter.trim()) return;

			const articles = await mapArticlesFromRecords(results.map((r) => r.article));
			const articleByUrl = new Map(articles.map((article) => [article.url ?? '', article]));

			const mapped: RawSearchResult[] = [];
			for (const r of results) {
				const article = articleByUrl.get(r.url);
				if (!article) continue;
				mapped.push({
					article,
					match: { before: r.before, matchText: r.matchText, after: r.after }
				});
			}
			viewState.rawSearchResults = mapped;
		} catch (error) {
			console.warn('[raw-search] error', error);
			loadingStore.fail(loadingId, error instanceof Error ? error.message : String(error));
			if (runId !== rawSearchRunSeq) return;
			if (trimmed === viewState.unifiedFilter.trim()) viewState.rawSearchResults = [];
		} finally {
			loadingStore.finish(loadingId);
			// Only the run that is still current may flip the flag: a late
			// `finally` from a superseded run must not clear the loading state
			// of the run that replaced it.
			if (runId === rawSearchRunSeq) viewState.rawSearchLoading = false;
		}
	}

	$effect(() => {
		if (viewState.unifiedFilter.trim().length < 4) {
			viewState.rawSearchResults = null;
			// Auto-cancel the in-flight scan. `rawSearchLoading` is untouched on
			// purpose: the cancelled run returns in milliseconds and its own
			// `finally` clears it (its runId is still current — no new run
			// started).
			if (viewState.rawSearchLoading && activeRawSearchRunId) {
				void invoke('cancel_raw_search', { runId: activeRawSearchRunId });
			}
		}
	});

	$effect(() => {
		const filter = viewState.unifiedFilter.trim();
		if (!filter) return;
		const timeout = setTimeout(() => void handleRawSearch(filter), 1000);
		return () => clearTimeout(timeout);
	});

	const KEYWORD_SEARCH_DEBOUNCE_MS = 250;
	const MIN_KEYWORD_SEARCH_CHARS = 2;
	let keywordSearchGeneration = 0;

	async function runKeywordSearch(
		generation: number,
		query: string,
		profileIds: string[],
		domainIds: string[],
		categoryIds: string[],
		favorite: boolean | undefined
	) {
		viewState.keywordSearchLoading = true;
		try {
			const articles = await searchArticlesByKeywords({
				query,
				profileIds,
				domainIds,
				categoryIds,
				favorite
			});
			if (generation !== keywordSearchGeneration) return;
			viewState.keywordSearchResults = articles;
		} catch (error) {
			console.warn('[keyword-search] error', error);
			if (generation !== keywordSearchGeneration) return;
			viewState.keywordSearchResults = [];
		} finally {
			if (generation === keywordSearchGeneration) viewState.keywordSearchLoading = false;
		}
	}

	$effect(() => {
		const query = viewState.unifiedFilterDraft.trim();
		const profileIds = articleFilters.ids('profiles');
		const domainIds = articleFilters.ids('domains');
		const categoryIds = articleFilters.ids('categories');
		const favorite = viewState.onlyFavorites ? true : undefined;

		const generation = ++keywordSearchGeneration;
		if (query.length < MIN_KEYWORD_SEARCH_CHARS) {
			viewState.keywordSearchResults = null;
			viewState.keywordSearchLoading = false;
			return;
		}

		const timeout = setTimeout(() => {
			void runKeywordSearch(generation, query, profileIds, domainIds, categoryIds, favorite);
		}, KEYWORD_SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timeout);
	});

	// Typing reopens the filters panel. The guard keeps mount and manual opens
	// (F) with an empty input untouched; manual emptying is handled by the
	// input's onChange so programmatic clears do not wipe selected facets.
	let filterInputHadText = false;
	$effect(() => {
		const hasText = viewState.unifiedFilterDraft.trim().length > 0;
		if (hasText === filterInputHadText) return;
		filterInputHadText = hasText;
		if (!hasText) return;
		// A clear landing while the panel warms up must not resurrect it.
		void articleFilters.openFiltersPanel().then(() => {
			if (!viewState.unifiedFilterDraft.trim()) articleFilters.filtersPanelVisible = false;
		});
	});

	async function handleDeleteProfile(profileId: string) {
		const result = await deleteProfileById(profileId);
		if (result.success) {
			articleFilters.removeById(profileId);
			articleCacheStore.removeProfile(profileId);
			await Promise.all([articleCacheStore.refreshProfiles(), articleCacheStore.refreshDomains()]);
		}
	}

	async function handleTitleClick() {
		await readClipboardAndHandle();
	}

	const pHotkey = createHotkey(
		'P',
		async () => {
			if (!viewState.hoveredProfileName) return;
			const profile = articleCacheStore.profilesWithArticles.find(
				(p) => p.name === viewState.hoveredProfileName
			);
			if (!profile) return;
			try {
				await scrapStore.fetchMissingProfileVideos(profile.id, { maxVideos: 1 });
			} catch (error) {
				console.error('Failed to fetch profile videos', error);
			}
			articleCacheStore.invalidateProfiles();
			await articleCacheStore.refreshProfiles();
		},
		() => ({
			enabled: viewState.hoveredProfileName !== null,
			ignoreInputs: true
		})
	);

	const dHotkey = createHotkey(
		'D',
		async () => {
			if (!viewState.hoveredProfileId) return;
			await handleDeleteProfile(viewState.hoveredProfileId);
		},
		() => ({
			enabled: viewState.hoveredProfileId !== null,
			ignoreInputs: true
		})
	);

	// Visual tab order: derived from PROFILE_ARTICLE_TABS so the hotkeys always
	// match the rendered icon order (ArrowRight moves to the tab on its right,
	// ArrowLeft to the one on its left). TTS owns the plain arrows while
	// playback is active (seek), and overlays own them otherwise, so the
	// switch stays disabled then.
	const TAB_ORDER: ProfileArticleTabId[] = PROFILE_ARTICLE_TABS.map((tab) => tab.id);

	function switchTab(delta: 1 | -1) {
		const currentIndex = TAB_ORDER.indexOf(viewState.activeProfileArticleTab);
		const next = TAB_ORDER[currentIndex + delta];
		if (!next) return;
		tabAnimationStore.recordTabChange(next);
		viewState.activeProfileArticleTab = next;
	}

	const leftHotkey = createHotkey(
		'ArrowLeft',
		() => switchTab(-1),
		() => ({
			enabled: !viewState.overlayOpen && !ttsState.isPlaying && !ttsState.isPaused,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	const rightHotkey = createHotkey(
		'ArrowRight',
		() => switchTab(1),
		() => ({
			enabled: !viewState.overlayOpen && !ttsState.isPlaying && !ttsState.isPaused,
			ignoreInputs: true,
			stopPropagation: true,
			preventDefault: true
		})
	);

	// Global health polling: the flags it writes into `viewState` are rendered
	// by the Settings modal's Services block, so it runs here (always mounted)
	// instead of only while the modal is open.
	$effect(() => {
		const stopLlama = startLlamaHealthPolling();
		const stopExternal = startExternalServicesHealthPolling();
		return () => {
			stopLlama();
			stopExternal();
		};
	});

	$effect(() => {
		void getCategories().then((categories) => {
			viewState.categories = categories;
		});
	});
</script>

<div
	bind:this={toolbarEl}
	class="dashboard-toolbar-container"
	/* Auto-hide on scroll intentionally disabled for the filters panel layout
	   (and the toolbar is in normal flow now, so hiding it would reflow the
	   dashboard rather than overlay it). To re-enable, restore the action
	   import and add:
	   use:autoHide={{ scrollContainerId: 'dashboard-content' }} */
>
	<div class="page-topbar page-content">
		<Toolbar layout="grid" iconSize={20}>
			<div class="toolbar-leading">
				<div class="toolbar-left">
					<LuminousText
						mode="random"
						size="1.4rem"
						glowOpacity={0.5}
						onclick={handleTitleClick}
						aria-label="Paste clipboard URL"
					>
						Things
					</LuminousText>
				</div>
				<div class="toolbar-center">
					<Input
						type="text"
						bind:this={searchInput}
						bind:value={viewState.unifiedFilterDraft}
						search
						keepValueOnEnter
						onChange={handleSearchInputChange}
						onEnter={() => viewState.commitUnifiedFilter()}
						onEscape={handleSearchEscape}
						onFocus={() => void articleFilters.openFiltersPanel()}
					/>
					{#if articleFilters.hasClearable}
						<button
							type="button"
							class="filters-trigger"
							onclick={() => articleFilters.clearAll()}
							aria-label="Clear article filters"
							use:tooltip={{ content: 'Clear filters {shift+x}' }}
						>
							<Icon name="FunnelX" />
						</button>
					{/if}
				</div>
			</div>
			<div class="toolbar-tabs">
				<ProfileArticleTabs />
			</div>
			<div class="toolbar-actions">
				<!-- 	<button
		type="button"
		class="settings-trigger"
		onclick={() => (viewState.collapseProfiles = !viewState.collapseProfiles)}
		aria-label="Open settings"
	>
		<Icon name="ChevronRight" />
	</button> -->
				<button type="button" class="settings-trigger" aria-label="Toggle auto speech">
					<ToggleIcon
						name="Speech"
						bind:checked={viewState.autoSpeechEnabled}
						tooltipProps={{ content: 'auto start voice' }}
					/>
				</button>
				<button type="button" class="settings-trigger" aria-label="Translate to current language">
					<ToggleIcon
						name="Languages"
						bind:checked={viewState.forceLanguageEnabled}
						tooltipProps={{ content: 'translate to current language' }}
					/>
				</button>

				<button type="button" class="settings-trigger" aria-label="Toggle read copied text">
					<ToggleIcon
						name="MessageSquareText"
						bind:checked={viewState.clipboardTtsEnabled}
						tooltipProps={{ content: 'read copied text' }}
					/>
				</button>
				<button type="button" class="settings-trigger" aria-label="Toggle capture only on paste">
					<ToggleIcon
						name="File"
						bind:checked={viewState.captureOnlyOnPaste}
						tooltipProps={{ content: 'capture only (no analysis)' }}
					/>
				</button>
				<ClipboardChatIcon
					icon="BookOpenText"
					tooltip="explain clipboard for speech"
					contextLabel="clipboard"
					systemPrompt={promptState.resolve('agentExplainSystem')}
					userPrompt={promptState.resolve('agentExplainUser')}
					hotkey="E"
				/>
				<ToolbarDivider />
				<button type="button" class="settings-trigger" aria-label="Toggle embeddings generation">
					<ToggleIcon
						name="FileDigit"
						bind:checked={viewState.embeddingsEnabled}
						tooltipProps={{ content: 'generate embeddings' }}
					/>
				</button>
				<ToolbarDivider />
				<button
					type="button"
					class="settings-trigger"
					onclick={() => drawersState.open('downloads')}
					aria-label="Open downloads"
				>
					<Icon name="ListMusic" size={18} />
				</button>
				<ToolbarDivider />
				<button
					type="button"
					class="settings-trigger"
					onclick={() => voiceSettingsState.openTts()}
					aria-label="Open settings"
				>
					<Icon name="AudioWaveform" size={25} />
				</button>

				<button
					type="button"
					class="settings-trigger"
					onclick={() => drawersState.open('settings')}
					aria-label="Open settings"
				>
					<Icon name="SlidersHorizontal" size={25} />
				</button>
			</div>
		</Toolbar>
	</div>
</div>

<div class="dashboard-container" class:filters-open={articleFilters.filtersPanelVisible}>
	{#if articleFilters.filtersPanelVisible}
		<div class="filters-sidebar-slot">
			<ArticleFiltersSidebar />
		</div>
	{/if}
	<div id="dashboard-content" class="dashboard-content" class:snap-on={viewState.gridSnapEnabled}>
		<div class="dashboard-content__inner page-content">
			{#if viewState.activeProfileArticleTab === 'profiles'}
				<ProfilesTab />
			{:else if viewState.activeProfileArticleTab === 'domains'}
				<DomainsTab />
			{:else if viewState.activeProfileArticleTab === 'music'}
				<MusicTab />
			{:else if viewState.activeProfileArticleTab === 'categories'}
				<CategoriesTab />
			{:else if viewState.activeProfileArticleTab === 'raw'}
				<RawTab />
			{:else}
				<ArticlesTab />
			{/if}
		</div>
	</div>
</div>

<style>
	.page-topbar {
		/* Single header row: (title + search) | tabs | toolbar. The two 1fr side
		   tracks are equal, so the center tabs track is viewport-centered.
		   Toolbar.svelte reads these vars so its scoped grid styles never have
		   to fight specificity. */
		--search-width: clamp(120px, 14vw, 200px);
		--toolbar-grid-columns: 1fr auto 1fr;
		--toolbar-grid-areas: 'leading tabs actions';
		padding-inline: 1rem;
	}

	/* Groups title + search on the left in the single-row layout. When the tabs
	   wrap, `display: contents` dissolves this box so its children become grid
	   items again and can occupy their own rows. */
	.toolbar-leading {
		grid-area: leading;
		display: flex;
		align-items: center;
		gap: 1rem;
		min-width: 0;
	}

	.toolbar-actions {
		display: flex;
		align-items: center;
		grid-area: actions;
		justify-self: end;
		justify-content: flex-end;
		row-gap: 0.3rem;
	}

	.toolbar-left {
		display: flex;
		align-items: center;
		gap: 2rem;
		grid-area: title;
		justify-self: start;
	}

	.toolbar-tabs {
		display: flex;
		align-items: center;
		grid-area: tabs;
		justify-self: center;
		width: max-content;
		max-width: 100%;
		min-width: 0;
	}

	.settings-trigger {
		all: unset;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		padding: 0.45rem;
		flex-shrink: 0;
	}

	.dashboard-container {
		/* One minmax(0, 1fr) row gives `.dashboard-content` a definite height,
		   so its `overflow-y: auto` actually scrolls the article list (and
		   anchors ArticleList's sticky rail) instead of being clipped by this
		   box's `overflow: hidden`. With the filters panel open the same grid
		   splits into a filter column on the left and the results/content
		   column on the right. */
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		grid-template-rows: minmax(0, 1fr);
		/* Full-bleed: span the viewport (main insets its children by the page
		   gutter) while `.dashboard-content` re-applies the gutter to the
		   article grid. */
		max-width: 100%;
		align-self: stretch;
		/* margin-inline: calc(var(--page-gutter-x) * -1); */
		/* In flow under the header: main is a 100vh flex column, so this fills
		   the height left by the toolbar. */
		flex: 1 1 0%;
		min-height: 0;
		overflow: hidden;
		/* 		background-image: linear-gradient(
			-30deg,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--primary-color) 9%, black)
		); */
	}

	.dashboard-container.filters-open {
		grid-template-columns: clamp(18rem, 24vw, 26rem) minmax(0, 1fr);
	}

	.filters-sidebar-slot {
		min-width: 0;
		min-height: 0;
		overflow: hidden;
		background: var(--toolbar-gradient);
	}

	.dashboard-content {
		min-width: 0;
		min-height: 0;
		overflow-y: auto;

		padding-inline: var(--page-gutter-x);
	}

	.dashboard-content__inner {
		min-width: 0;
	}

	/* Opt-in row snapping of the entity grid (Settings → Cards → Grid). The
	   grid rows are static while scrolling, so their snap points never move.
	   `proximity`, not `mandatory`: rows differ in height and a row taller
	   than the viewport would trap the scroll otherwise. */
	.dashboard-content.snap-on {
		scroll-snap-type: y proximity;
	}

	.dashboard-toolbar-container {
		/* In normal flow (was fixed): main is a 100vh flex column and the
		   dashboard below flexes to fill the remaining height, so the header
		   needs no clearance padding and stays aligned with the content.
		   The header is a single Toolbar, so no flex-column stack is needed. */
		--toolbar-padding: 12px;
		position: relative;
		z-index: 10;
		width: 100%;
		flex-shrink: 0;
		/* Horizontal inset comes from main's --page-gutter-x (was 2rem, which
		   misaligned the toolbar against the article grid). */
		padding: var(--toolbar-padding) 4rem;
		opacity: 1;
		background: var(--toolbar-gradient);
		border-bottom: 1px solid rgba(255, 255, 255, 0.103);
	}

	.toolbar-center {
		display: flex;
		align-items: center;
		grid-area: search;
		width: var(--search-width);
		min-width: 0;
		flex-shrink: 1;
		gap: 0.3rem;
	}

	/* Below ~1200px title + search + tabs + toolbar stop fitting in one row.
	   Only the tabs wrap: row 1 keeps `title | search | actions`, row 2 gives
	   the tabs a full-width centered strip. */
	@media (max-width: 1200px) {
		.page-topbar {
			--toolbar-grid-columns: auto minmax(0, 1fr) auto;
			--toolbar-grid-areas: 'title search tabs tabs tabs actions';
		}

		.toolbar-leading {
			display: contents;
		}

		.toolbar-center {
			width: 100%;
		}
	}

	/* Even narrower: the search drops to its own row as it did before, while
	   the tabs stay on the last row. */
	@media (max-width: 1000px) {
		.page-topbar {
			--toolbar-grid-areas: 'title search actions' 'tabs tabs tabs';
		}

		.toolbar-center {
			max-width: 40rem;
			margin-inline: auto;
		}
	}

	@media (max-width: 700px) {
		.toolbar-center {
			max-width: none;
		}
	}

	/* Search input stretches to fill the center slot next to the filter icon. */
	.toolbar-center :global(.search-wrapper) {
		flex: 1;
	}

	.filters-trigger {
		all: unset;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		cursor: pointer;
		padding: 0.35rem;
		flex-shrink: 0;
		/* Only mounted while a facet is active, so it is always "lit". The
		   shadow snaps on hover: animating `filter` repaints every frame. */
		filter: drop-shadow(0 0 6px var(--primary-color));
	}

	.filters-trigger:hover {
		filter: drop-shadow(0 0 10px var(--primary-color));
	}
</style>
