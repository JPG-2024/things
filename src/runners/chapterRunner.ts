/**
 * Chapter analysis runner: the queue entry body for summarizing all chapters
 * or a single chapter of a YouTube article.
 *
 * Chapter summaries are session-only; only the final merged summary of a full
 * chapters run is persisted, replacing the article summary while keeping the
 * existing window rows untouched.
 */
import { articleState } from '@/stores/articleStore.svelte';
import { viewState } from '@/stores/viewStore.svelte';
import { getArticleAnalysis, getArticleByUrl, saveArticleAnalysis } from '@/stores/webStore';
import { readRawContent } from '@/lib/utils/rawContent';
import {
	analyzeChapters,
	analyzeSingleChapter,
	buildChapterSlices
} from '@/lib/utils/chapterAnalysis';
import { throwIfRunCancelled } from '@/runners/shared/runCancellation';

export async function runChaptersAnalysis(url: string): Promise<void> {
	throwIfRunCancelled(url);
	const article = await getArticleByUrl(url);
	const chapters = Array.isArray(article?.chapters) ? article.chapters : [];
	if (chapters.length === 0) {
		throw new Error(`Video "${url}" has no chapters to summarize`);
	}

	const body = (await readRawContent(url)) ?? '';
	if (!body.trim()) {
		throw new Error(`Video "${url}" has no transcript to analyze`);
	}

	const slices = buildChapterSlices(body, chapters);
	if (slices.length === 0) {
		throw new Error(
			`Video "${url}" has no chapter transcript offsets — refresh it to recapture the chapters`
		);
	}

	const existingAnalysis = await getArticleAnalysis(url);
	throwIfRunCancelled(url);

	if (articleState.isCurrent(url)) {
		articleState.setChapterSummaries({});
		articleState.setChapterRun({
			kind: 'all',
			chapterIndex: null,
			done: 0,
			total: slices.length
		});
		articleState.setChapterFinalStreaming(null);
	}

	try {
		const result = await analyzeChapters(slices, {
			model: viewState.aiModel,
			onChapterStart: (_chapterIndex, done, total) => {
				if (!articleState.isCurrent(url)) return;
				articleState.setChapterRun({ kind: 'all', chapterIndex: null, done, total });
			},
			onChapterSummary: (chapterIndex, summary, done, total) => {
				if (!articleState.isCurrent(url)) return;
				articleState.setChapterSummary(chapterIndex, summary);
				articleState.setChapterRun({ kind: 'all', chapterIndex: null, done, total });
			},
			onFinalStart: () => {
				if (!articleState.isCurrent(url)) return;
				articleState.setChapterFinalStreaming('');
			},
			onFinalToken: (token) => {
				if (!articleState.isCurrent(url)) return;
				articleState.appendChapterFinalToken(token);
			}
		});

		throwIfRunCancelled(url);
		const divisor = existingAnalysis?.divisor ?? null;
		const windows = existingAnalysis?.windows ?? [];
		const entities = existingAnalysis?.entities ?? [];
		await saveArticleAnalysis({ url, summary: result.summary, divisor, windows, entities });

		if (articleState.isCurrent(url)) {
			articleState.setAnalysis({ windows, summary: result.summary, divisor, entities });
		}
	} finally {
		if (articleState.isCurrent(url)) {
			articleState.setChapterRun(null);
			articleState.setChapterFinalStreaming(null);
		}
	}
}

export async function runSingleChapterSummary(url: string, chapterIndex: number): Promise<void> {
	throwIfRunCancelled(url);
	const article = await getArticleByUrl(url);
	const chapters = Array.isArray(article?.chapters) ? article.chapters : [];
	const chapter = chapters[chapterIndex];
	if (!chapter) {
		throw new Error(`Chapter ${chapterIndex + 1} not found for "${url}"`);
	}

	const body = (await readRawContent(url)) ?? '';
	if (!body.trim()) {
		throw new Error(`Video "${url}" has no transcript to analyze`);
	}

	throwIfRunCancelled(url);
	if (articleState.isCurrent(url)) {
		articleState.setChapterRun({
			kind: 'single',
			chapterIndex,
			done: 0,
			total: 1
		});
	}

	try {
		const summary = await analyzeSingleChapter(body, chapter, { model: viewState.aiModel });
		throwIfRunCancelled(url);
		if (articleState.isCurrent(url)) {
			articleState.setChapterSummary(chapterIndex, summary);
		}
	} finally {
		if (articleState.isCurrent(url)) {
			const run = articleState.currentArticle.chapterRun;
			if (run?.kind === 'single' && run.chapterIndex === chapterIndex) {
				articleState.setChapterRun(null);
			}
		}
	}
}
