/**
 * Chapter analysis: summarizes each video chapter from its slice of the stored
 * transcript, then merges those chapter summaries into the final block.
 *
 * Unlike windows there is no divisor ladder: the chapter markers define the
 * slices. Runs sequentially because the local inference server is single
 * threaded.
 */
import { sliceChapterText } from '@/lib/utils/chapterText';
import type { ChapterSummaryProcessor } from '@/runners/shared/processors/types';
import type { YouTubeChapter } from '@/types/youtube.types';

export interface ChapterSlice {
	/** Original position of the chapter in the article's chapters list. */
	index: number;
	chapter: YouTubeChapter;
	text: string;
}

export interface ChapterAnalysisOptions {
	model?: string;
	signal?: AbortSignal;
	/** Called before each chapter's summary call; `done` excludes this one. */
	onChapterStart?: (chapterIndex: number, done: number, total: number) => void;
	/** Called as soon as one chapter summary is ready. */
	onChapterSummary?: (chapterIndex: number, summary: string, done: number, total: number) => void;
	onFinalStart?: () => void;
	onFinalToken?: (token: string) => void;
}

export interface ChapterAnalysisResult {
	summaries: Array<{ index: number; summary: string }>;
	summary: string;
}

/** Chapters that have transcript text, preserving their original indices. */
export function buildChapterSlices(body: string, chapters: YouTubeChapter[]): ChapterSlice[] {
	const slices: ChapterSlice[] = [];
	chapters.forEach((chapter, index) => {
		const text = sliceChapterText(body, chapter);
		if (text) slices.push({ index, chapter, text });
	});
	return slices;
}

export async function runChapterSlices(
	processor: ChapterSummaryProcessor,
	slices: ChapterSlice[],
	options: ChapterAnalysisOptions = {}
): Promise<ChapterAnalysisResult> {
	if (slices.length === 0) {
		throw new Error('No chapters with transcript text available');
	}

	const summaries: Array<{ index: number; summary: string }> = [];
	let done = 0;

	for (const slice of slices) {
		options.onChapterStart?.(slice.index, done, slices.length);
		const chunk = await processor.processChapter(
			{ title: slice.chapter.title, text: slice.text },
			slice.index
		);
		done += 1;
		summaries.push({ index: slice.index, summary: chunk.summary });
		options.onChapterSummary?.(slice.index, chunk.summary, done, slices.length);
	}

	options.onFinalStart?.();
	const final = await processor.combineChapters(
		summaries.map(({ summary }) => ({ summary })),
		{
			signal: options.signal,
			...(options.onFinalToken ? { onToken: options.onFinalToken } : {})
		}
	);

	return { summaries, summary: final.summary };
}

export async function analyzeChapters(
	slices: ChapterSlice[],
	options: ChapterAnalysisOptions = {}
): Promise<ChapterAnalysisResult> {
	const { chapterSummaryProcessor } = await import('@/runners/shared/processors');
	const processor = chapterSummaryProcessor.build({ model: options.model });
	return runChapterSlices(processor, slices, options);
}

/** Summarizes one chapter on demand; the result stays in session memory. */
export async function analyzeSingleChapter(
	body: string,
	chapter: YouTubeChapter,
	options: { model?: string; signal?: AbortSignal } = {}
): Promise<string> {
	const text = sliceChapterText(body, chapter);
	if (!text) {
		throw new Error(`Chapter "${chapter.title}" has no transcript text`);
	}

	const { chapterSummaryProcessor } = await import('@/runners/shared/processors');
	const processor = chapterSummaryProcessor.build({ model: options.model });
	return summarizeChapterWithProcessor(processor, { title: chapter.title, text });
}

export async function summarizeChapterWithProcessor(
	processor: ChapterSummaryProcessor,
	chapter: { title: string; text: string },
	index = 0
): Promise<string> {
	const result = await processor.processChapter(chapter, index);
	return result.summary;
}
