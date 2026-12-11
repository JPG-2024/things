/**
 * Processor registry. The article runner has one window analytic: the
 * persisted summary.
 */
export { windowSummaryProcessor } from './windowSummary';
export type {
	CombineOptions,
	WindowSummaryChunkData,
	WindowSummaryFinal,
	WindowSummaryProcessor,
	WindowSummaryProcessorConfig,
	WindowSummaryProcessorDef
} from './types';
