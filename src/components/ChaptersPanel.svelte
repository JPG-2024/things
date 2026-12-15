<script lang="ts">
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import Icon from '@/components/Icon.svelte';
	import { articleState } from '@/stores/articleStore.svelte';
	import { articleManager } from '@/runners/articleManager.svelte';
	import { playerStore } from '@/stores/playerStore.svelte';
	import { hasChapterText } from '@/lib/utils/chapterText';
	import { formatYouTubeTimestamp, youTubeVideoId } from '@/lib/utils/youtube/helpers';
	import type { YouTubeChapter } from '@/types/youtube.types';

	const article = $derived(articleState.currentArticle);
	const chapters = $derived(article.chapters);
	const summaries = $derived(article.chapterSummaries);
	const chapterRun = $derived(article.chapterRun);
	const allRun = $derived(chapterRun?.kind === 'all' ? chapterRun : null);
	const singleRunIndex = $derived(
		chapterRun?.kind === 'single' ? (chapterRun.chapterIndex ?? null) : null
	);
	const articleBusy = $derived(article.status === 'running' || article.status === 'loading');
	const managerBusy = $derived(
		articleManager.active?.url === article.url &&
			(articleManager.active?.kind === 'chapters' || articleManager.active?.kind === 'chapter')
	);
	const chapterBusy = $derived(chapterRun !== null || managerBusy);
	const hasAnyChapterText = $derived(chapters.some((chapter) => hasChapterText(chapter)));
	const canRunAll = $derived(
		!articleBusy && !chapterBusy && chapters.length > 0 && hasAnyChapterText
	);

	function playChapter(chapter: YouTubeChapter): void {
		const url = article.url;
		const videoId = url ? youTubeVideoId(url) : null;
		if (!url || !videoId) return;

		if (playerStore.active?.videoId === videoId) {
			if (playerStore.minimized) playerStore.restore();
			playerStore.requestSeek(chapter.start_time);
			return;
		}
		playerStore.openFromUrl(url, article.thumbnailSrc, chapter.start_time);
	}

	function runAllChapters(): void {
		if (!article.url || !canRunAll) return;
		articleManager.summarizeChapters(article.url);
	}

	function summarizeChapter(index: number, chapter: YouTubeChapter): void {
		if (!article.url || articleBusy || chapterBusy || !hasChapterText(chapter)) return;
		articleManager.summarizeChapter(article.url, index);
	}
</script>

<div class="chapters-panel">
	{#if chapters.length === 0}
		<p class="chapter-empty">No chapters available for this video.</p>
	{:else}
		<div class="chapters-toolbar">
			<button type="button" class="run-button" onclick={runAllChapters} disabled={!canRunAll}>
				{#if allRun}
					Summarizing chapters… {allRun.done}/{allRun.total}
				{:else}
					Summarize chapters
				{/if}
			</button>
			{#if !hasAnyChapterText}
				<span class="chapters-hint">Refresh the article to recapture chapter text offsets.</span>
			{/if}
		</div>

		<ol class="chapter-list">
			{#each chapters as chapter, index (chapter.start_time)}
				{@const summary = summaries[index]}
				<li class="chapter-item">
					<div class="chapter-heading">
						<button type="button" class="chapter-row" onclick={() => playChapter(chapter)}>
							<span class="chapter-time">{formatYouTubeTimestamp(chapter.start_time)}</span>
							<span class="chapter-title">{chapter.title}</span>
						</button>
						<Icon
							name="Sparkles"
							size={16}
							onClick={() => summarizeChapter(index, chapter)}
							disabled={articleBusy || chapterBusy || !hasChapterText(chapter)}
							ariaLabel="Summarize chapter"
							tooltipProps={{ content: 'Summarize chapter' }}
						/>
					</div>

					{#if singleRunIndex === index && summary === undefined}
						<div class="chapter-pending">summarizing…</div>
					{:else if summary}
						<div class="chapter-summary">
							<MarkdownRenderer content={summary} fontSize={0.7} />
						</div>
					{/if}
				</li>
			{/each}
		</ol>
	{/if}
</div>

<style>
	.chapters-panel {
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}

	.chapters-toolbar {
		display: flex;
		align-items: center;
		flex-wrap: wrap;
		gap: 0.75rem;
	}

	.run-button {
		border: 1px solid var(--gray-700);
		border-radius: var(--radius-sm);
		background: transparent;
		color: var(--primary-color);
		font-family: var(--font-secondary);
		font-size: 0.78rem;
		font-weight: bold;
		padding: 0.4rem 0.75rem;
		cursor: pointer;
		transition: background 0.15s ease;
	}

	.run-button:hover:not(:disabled) {
		background: var(--hover-bg);
	}

	.run-button:disabled {
		opacity: 0.5;
		cursor: default;
	}

	.chapters-hint,
	.chapter-empty,
	.chapter-pending {
		font-family: var(--font-secondary);
		font-size: 0.78rem;
		opacity: 0.65;
	}

	.chapter-pending {
		font-style: italic;
		opacity: 0.5;
	}

	.chapter-empty {
		margin: 0;
		padding: 1rem 0;
	}

	.chapter-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
		font-family: var(--font-secondary);
	}

	.chapter-item {
		display: flex;
		flex-direction: column;
		gap: 0.35rem;
		padding-bottom: 0.5rem;
	}

	.chapter-item:last-child {
		padding-bottom: 0;
	}

	.chapter-heading {
		display: flex;
		align-items: center;
		gap: 0.5rem;
	}

	.chapter-row {
		all: unset;
		flex: 1;
		display: flex;
		align-items: baseline;
		gap: 0.75rem;
		min-width: 0;
		box-sizing: border-box;
		padding: 0.35rem 0.5rem;
		border-radius: var(--radius-sm);
		cursor: pointer;
	}

	.chapter-row:hover {
		background: var(--hover-bg);
	}

	.chapter-row:focus-visible {
		outline: 1px solid var(--primary-color);
	}

	.chapter-time {
		flex: 0 0 auto;
		min-width: 3.5rem;
		font-size: 0.75rem;
		font-variant-numeric: tabular-nums;
		color: var(--primary-color);
	}

	.chapter-title {
		font-size: 0.82rem;
		line-height: 1.3;
		color: var(--gray-100);
	}

	.chapter-summary {
		padding-left: calc(3.5rem + 0.75rem + 0.5rem);
	}
</style>
