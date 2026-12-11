/**
 * Contracts of the window processors of the article runner: the summary
 * (the persisted analytic).
 */

/** Result of summarizing one window. */
export interface WindowSummaryChunkData {
	summary: string;
	/** Short label of the window summary; absent when the title call failed. */
	title?: string;
}

/** Result of merging every window summary. */
export interface WindowSummaryFinal {
	summary: string;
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
}

export interface WindowSummaryProcessorDef {
	type: 'windowSummary';
	build: (config: WindowSummaryProcessorConfig) => WindowSummaryProcessor;
}
