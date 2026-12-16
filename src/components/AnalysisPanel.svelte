<script lang="ts">
	import { fly } from 'svelte/transition';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import RevealText from '@/components/RevealText.svelte';
	import Spacer from '@/components/Spacer.component.svelte';
	import Tabs from '@/components/Tabs.svelte';
	import ChaptersPanel from '@/components/ChaptersPanel.svelte';
	import MarkdownModal from '@/components/MarkdownModal.svelte';
	import Icon from '@/components/Icon.svelte';
	import PromptSettingsModal from '@/components/modals/PromptSettingsModal.svelte';
	import RangeSelector from '@/components/inputs/RangeSelector.svelte';
	import { articleState } from '@/stores/articleStore.svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { articleManager } from '@/runners/articleManager.svelte';
	import { readRawWindow } from '@/lib/utils/rawContent';
	import { detectSource } from '@/runners/articleSources';
	import {
		clampWindowLevel,
		WINDOW_DIVISOR_LADDER,
		windowLevelForDivisor
	} from '@/lib/utils/windowAnalysis';
	import type { ArticleWindow } from '@/types/articleAnalysis.types';

	type Props = {
		/** Windows to render. Defaults to the ones of the open article. */
		windows?: ArticleWindow[];
	};

	let { windows = undefined }: Props = $props();

	const ANALYSIS_TABS = [
		{ id: 'windows', label: 'Windows' },
		{ id: 'chapters', label: 'Chapters' }
	];

	const article = $derived(articleState.currentArticle);
	const visibleWindows = $derived(windows ?? article.analysis?.windows ?? []);
	const summary = $derived(article.analysis?.summary ?? '');
	const entities = $derived(article.analysis?.entities ?? []);
	const isRunning = $derived(article.status === 'running' && article.step === 'analysis');
	const isChapterFinalStreaming = $derived(article.chapterFinalStreaming !== null);
	const isStreamingFinal = $derived(
		(isRunning && article.finalStreaming !== null) || isChapterFinalStreaming
	);
	const finalBlock = $derived(
		isChapterFinalStreaming
			? (article.chapterFinalStreaming ?? '')
			: isRunning
				? (article.finalStreaming ?? '')
				: summary
	);

	const isYoutube = $derived(article.url ? detectSource(article.url) === 'youtube' : false);
	let activeTab = $state('windows');
	const isChaptersTab = $derived(isYoutube && activeTab === 'chapters');

	/**
	 * Web articles split by markdown headings and have no knob: the slider is
	 * only offered for the sources that split by level (raw and YouTube).
	 */
	const showLevelControl = $derived(article.url ? detectSource(article.url) !== 'web' : false);

	/**
	 * The slider always shows the level the run *executed*, never the one that
	 * was requested: the context-overflow ladder may have climbed past it.
	 */
	const executedLevel = $derived(
		windowLevelForDivisor(article.analysis?.divisor ?? null) ??
			clampWindowLevel(viewState.windowLevel)
	);

	// Writable derived: the slider follows the executed level, and the user
	// can drag it to request a different one.
	let sliderIndex = $derived(executedLevel);

	const previewDivisor = $derived(WINDOW_DIVISOR_LADDER[sliderIndex] ?? executedLevel);

	/**
	 * Stored windows start collapsed: the title list is enough when the
	 * article was not processed now. A run opens the panel so its windows
	 * stream in visibly, then closes it when the run succeeds. Neither effect
	 * reads `windowsOpen`, so a manual toggle is never fought mid-article.
	 */
	let windowsOpen = $state(false);
	let runActive = false;
	let shownUrl = '';

	$effect(() => {
		if (article.url === shownUrl) return;
		shownUrl = article.url;
		runActive = false;
		windowsOpen = false;
		activeTab = 'windows';
	});

	$effect(() => {
		if (isRunning) {
			runActive = true;
			windowsOpen = true;
			return;
		}
		if (!runActive) return;
		runActive = false;
		// A finished analysis collapses; a failed one keeps its partial windows
		// on screen, so there is something to inspect or to re-run.
		windowsOpen = !summary;
	});

	/**
	 * Auto-follow: while a run streams, windows append at the bottom of the
	 * grid in chronological order. The page itself scrolls (`#layout-main`),
	 * so following means keeping the grid bottom in view. The decision is
	 * measured *before* the new card is laid out: that is what makes "scrolled
	 * up to read an earlier window" pause the follow until the user returns
	 * to the bottom.
	 */
	const FOLLOW_SLACK_PX = 48;
	let gridEl = $state<HTMLDivElement | null>(null);
	let lastWindowCount = -1;
	let pendingFollow = false;

	function gridBottomVisible(): boolean {
		if (!gridEl) return true;
		const scroller = document.getElementById('layout-main');
		const bottom = scroller?.getBoundingClientRect().bottom ?? window.innerHeight;
		return gridEl.getBoundingClientRect().bottom <= bottom + FOLLOW_SLACK_PX;
	}

	$effect.pre(() => {
		const count = visibleWindows.length;
		if (count === lastWindowCount) return;
		const grew = count > lastWindowCount;
		// The first window of a run always follows, even when the panel starts
		// below the fold; later ones only follow while the bottom stays in view.
		pendingFollow = grew && (count === 1 || gridBottomVisible());
		lastWindowCount = count;
	});

	$effect(() => {
		// A finished run must not leave a pending follow behind: the next run
		// would spend it on the previous generation of windows.
		if (!isRunning) {
			pendingFollow = false;
			return;
		}
		if (visibleWindows.length === 0 || !pendingFollow) return;
		pendingFollow = false;
		// `nearest` leaves the page alone when the card is already visible and
		// reveals a card taller than the viewport from its top instead of
		// overshooting to the page bottom.
		gridEl?.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
	});

	let rawModalIndex = $state<number | null>(null);
	let rawModalText = $state('');
	let rawModalLoading = $state(false);
	let promptsOpen = $state(false);

	async function openRawText(index: number) {
		rawModalIndex = index;
		rawModalText = '';
		rawModalLoading = true;
		try {
			const window = visibleWindows[index];
			if (!window) return;
			rawModalText = await readRawWindow(article.url, window.start, window.end);
		} finally {
			rawModalLoading = false;
		}
	}

	/**
	 * Re-runs only the analysis (windows) and the title of the article. The
	 * category is never overwritten by a rerun.
	 */
	async function applyLevel(levelId: string) {
		const level = Number(levelId);
		if (!Number.isFinite(level) || level < 1) return;
		if (isRunning) return;

		const index = clampWindowLevel(
			WINDOW_DIVISOR_LADDER.indexOf(level as (typeof WINDOW_DIVISOR_LADDER)[number])
		);
		if (index === executedLevel) return;

		viewState.windowLevel = index;
		articleManager.rerunAnalysis(article.url, { windowLevel: index });
	}
</script>

{#snippet CollapsedWindows()}
	<ol class="chunk-title-list">
		{#each visibleWindows as window (window.index)}
			<li>{window.data.title ?? `Window ${window.index + 1}`}</li>
		{/each}
	</ol>
{/snippet}

{#snippet WindowsContent()}
	<div class="chunks-grid" bind:this={gridEl}>
		<!-- 						{#if isRunning && visibleWindows.length === 0}
						<div class="chunk-pending">waiting for the first window…</div>
					{/if} -->
		{#each visibleWindows as window, index (window.index)}
			<div class="chunk-item" transition:fly={{ duration: 300, y: 100 }}>
				<div class="chunk-heading">
					{#if window.data.title}
						<RevealText text={window.data.title} reveal={isRunning} fontSize="0.8rem" dot />
					{/if}
					<span class="chunk-raw-trigger">
						<Icon
							name="Code"
							size={22}
							ariaLabel="View raw text"
							tooltipProps={{ content: 'View raw text' }}
							onClick={() => void openRawText(index)}
						/>
					</span>
				</div>
				<div class="chunk-summary">
					<MarkdownRenderer content={window.data.summary} fontSize={0.7} />
				</div>
			</div>
		{/each}
	</div>
{/snippet}

<div class="analysis-shell">
	<!-- Always rendered, so the prompts are configurable even before the
		 first run. -->
	<div class="analysis-tabs">
		{#if isYoutube}
			<Tabs tabs={ANALYSIS_TABS} bind:activeTab />
		{/if}
		{#if showLevelControl && !isChaptersTab}
			<span class="level-label">window</span>
			<div class="level-slider">
				<RangeSelector
					id="window-level"
					min={0}
					max={WINDOW_DIVISOR_LADDER.length - 1}
					step={1}
					bind:value={sliderIndex}
					disabled={isRunning}
					onCommit={(i) => void applyLevel(String(WINDOW_DIVISOR_LADDER[i]))}
				/>
			</div>
			<span class="level-label">{previewDivisor}</span>
		{/if}
		<span class="prompts-trigger">
			<Icon
				name="Text"
				size={16}
				ariaLabel="Edit prompts"
				tooltipProps={{ content: 'edit prompts' }}
				onClick={() => (promptsOpen = true)}
			/>
		</span>
	</div>

	<!-- 		{#if isRunning && progress && progress.total > 0}
		<div class="progress-row">
			<span class="progress-label">analysing windows</span>
			<span class="progress-count">{progress.done}/{progress.total}</span>
		</div>
	{/if} -->

	{#if isYoutube}
		{#if activeTab === 'chapters'}
			<ChaptersPanel />
		{:else if visibleWindows.length > 0 || (isRunning && !isStreamingFinal)}
			<div class="windows-container">
				{@render WindowsContent()}
			</div>
		{/if}
	{:else if visibleWindows.length > 0 || (isRunning && !isStreamingFinal)}
		<div class="windows-container">
			<Spacer title="Windows" bind:opened={windowsOpen} collapsedSlot={CollapsedWindows}>
				{@render WindowsContent()}
			</Spacer>
		</div>
	{/if}

	{#if entities.length > 0}
		<div class="entities-section">
			<ul class="entity-list">
				{#each entities as entity (`${entity.type}:${entity.name}`)}
					<li class="entity-chip" data-type={entity.type}>
						<span class="entity-name">{entity.name}</span>
						<span class="entity-type">{entity.type}</span>
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if finalBlock}
		<div class="final-section">
			<MarkdownRenderer content={finalBlock} translatable={!isStreamingFinal} />
			<!-- 			{#if isStreamingFinal}
				<span class="typing-cursor" aria-hidden="true">▍</span>
			{/if} -->
		</div>
	{:else if isStreamingFinal}
		<!-- <div class="chunk-pending">generating final block…</div> -->
	{/if}

	<MarkdownModal
		show={rawModalIndex !== null}
		content={rawModalText}
		loading={rawModalLoading}
		onClose={() => (rawModalIndex = null)}
		rawToggle={false}
		compact
	/>

	<PromptSettingsModal show={promptsOpen} onClose={() => (promptsOpen = false)} />
</div>

<style>
	.analysis-shell {
		display: flex;
		flex-direction: column;
		gap: 3rem;
	}

	.analysis-tabs {
		display: flex;
		align-items: center;
		gap: 1rem;
	}

	.level-slider {
		flex: 1;
		max-width: 16rem;
	}

	.level-label {
		font-size: 0.82rem;
		opacity: 0.7;
		font-family: var(--font-secondary);
		color: var(--bg-color);
	}

	/* Panel-level action: pinned to the right edge of the tabs row. */
	.prompts-trigger {
		display: inline-flex;
		align-items: center;
		margin-left: auto;
	}

	.progress-row {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		font-size: 0.82rem;
		opacity: 0.7;
		font-variant-numeric: tabular-nums;
	}

	.progress-count {
		font-weight: bold;
	}

	.windows-container {
		width: 100%;
	}

	.chunks-grid {
		display: flex;
		flex-direction: column;
		gap: 1.25rem;
	}

	.chunk-item {
		padding-bottom: 1rem;
		border-bottom: 1px solid color-mix(in srgb, var(--bg-color) 12%, transparent);
	}

	.chunk-item:last-child {
		padding-bottom: 0;
		border-bottom: none;
	}

	.chunk-summary {
		min-width: 0;
	}

	.entities-section {
		width: 100%;
	}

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
		border: 1px solid color-mix(in srgb, var(--bg-color) 35%, transparent);
		border-radius: var(--radius-sm);
		padding: 0.25rem 0.5rem;
		font-family: var(--font-secondary);
		font-size: 0.7rem;
		line-height: 1.3;
	}

	.entity-name {
		font-weight: 600;
	}

	.entity-type {
		opacity: 0.55;
		font-size: 0.6rem;
		letter-spacing: 0.04em;
	}

	.chunk-pending {
		font-size: 0.75rem;
		opacity: 0.5;
		font-style: italic;
	}

	.chunk-title-list {
		margin: 0;
		padding: 1.25rem 0;
		padding-left: 1rem;
		display: flex;
		flex-direction: column;
		gap: 1rem;
		font-size: 0.8rem;
		font-family: var(--font-secondary);
	}

	.chunk-title-list li {
		list-style-type: square;
	}

	.chunk-title-list li::marker {
		color: var(--bg-color);
	}

	.chunk-heading {
		display: flex;
		gap: 0.6rem;
		align-items: flex-start;
		margin-bottom: 1rem;
		font-family: var(--font-secondary);
	}

	.chunk-raw-trigger {
		display: inline-flex;
		align-items: center;
	}

	.final-section {
	}

	.typing-cursor {
		color: var(--primary-color);
		animation: blink 1s steps(2, start) infinite;
	}

	@keyframes blink {
		50% {
			opacity: 0;
		}
	}
</style>
