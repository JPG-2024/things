/**
 * Contracts of the window processors of the article runner: the summary
 * (the persisted analytic).
 */

import type { AnalysisEntity } from '@/types/articleAnalysis.types';

/** Result of summarizing one window. */
export interface WindowSummaryChunkData {
	summary: string;
	/** Short label of the window summary; absent when the title call failed. */
	title?: string;
}

/** Result of merging every window summary. */
export interface WindowSummaryFinal {
	summary: string;
	/** Article-level named entities extracted from the joined window summaries. */
	entities: AnalysisEntity[];
}

/** Configuration of the window-summary processor. */
export interface WindowSummaryProcessorConfig {
	/** Model to use for the summarization calls. */
	model?: string;
	/** Extra completion options merged into every call. */
	completionOptions?: Record<string, unknown>;
}

/** The window-summary processor. */
export interface WindowSummaryProcessor {
	/** Summarizes one window. */
	processChunk: (chunk: string, index: number) => Promise<WindowSummaryChunkData>;
	/** Merges the window summaries into one summary; the final call streams. */
	combineChunks: (
		results: WindowSummaryChunkData[],
		options?: CombineOptions
	) => Promise<WindowSummaryFinal>;
}

/** Options that apply to one merge call. */
export interface CombineOptions {
	signal?: AbortSignal;
	/** Receives each token of the final, streamed call. */
	onToken?: (token: string) => void;
	/** Receives the article entities once extraction finishes. */
	onEntities?: (entities: AnalysisEntity[]) => void;
}

export interface WindowSummaryProcessorDef {
	type: 'windowSummary';
	build: (config: WindowSummaryProcessorConfig) => WindowSummaryProcessor;
}

/** One chapter fed to the chapter-summary processor. */
export interface ChapterSummaryInput {
	title: string;
	text: string;
}

/** Result of summarizing one chapter. */
export interface ChapterSummaryChunkData {
	summary: string;
}

/** Result of merging every chapter summary. */
export interface ChapterSummaryFinal {
	summary: string;
}

/** Configuration of the chapter-summary processor. */
export interface ChapterSummaryProcessorConfig {
	/** Model to use for the summarization calls. */
	model?: string;
	/** Extra completion options merged into every call. */
	completionOptions?: Record<string, unknown>;
}

/** The chapter-summary processor. */
export interface ChapterSummaryProcessor {
	/** Summarizes one chapter briefly. */
	processChapter: (chapter: ChapterSummaryInput, index: number) => Promise<ChapterSummaryChunkData>;
	/** Merges the chapter summaries into the final summary; the call streams. */
	combineChapters: (
		results: ChapterSummaryChunkData[],
		options?: CombineOptions
	) => Promise<ChapterSummaryFinal>;
}

export interface ChapterSummaryProcessorDef {
	type: 'chapterSummary';
	build: (config: ChapterSummaryProcessorConfig) => ChapterSummaryProcessor;
}
