/**
 * Processor registry. The article runner has one window analytic: the
 * persisted summary.
 */
export { chapterSummaryProcessor } from './chapterSummary';
export { windowSummaryProcessor } from './windowSummary';
export type {
	ChapterSummaryChunkData,
	ChapterSummaryFinal,
	ChapterSummaryInput,
	ChapterSummaryProcessor,
	ChapterSummaryProcessorConfig,
	ChapterSummaryProcessorDef,
	CombineOptions,
	WindowSummaryChunkData,
	WindowSummaryFinal,
	WindowSummaryProcessor,
	WindowSummaryProcessorConfig,
	WindowSummaryProcessorDef
} from './types';
