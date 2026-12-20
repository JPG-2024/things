import { classifyByCategoryEmbeddings } from '@/lib/utils/semanticEmbeddings';
import { describeErrorChain } from '@/stores/errorStore.svelte';
import type { AnalysisEntity } from '@/types/articleAnalysis.types';

/**
 * Classifies an article into category ids by comparing its document view
 * (`title + summary`) and unique entity names with the category centroids.
 *
 * Throws when the embedding classifier fails, so the caller can decide whether
 * to keep going with the profile categories only. The wrapper message carries
 * the cause's own message so the console line is readable without expanding
 * the `cause` chain in the devtools.
 */
export async function classifyArticleCategory(params: {
	title?: string | null;
	summary?: string | null;
	entities: AnalysisEntity[];
}): Promise<string[]> {
	try {
		return await classifyByCategoryEmbeddings(params);
	} catch (error) {
		const reason = describeErrorChain(error);
		throw new Error(
			reason ? `Category classification failed: ${reason}` : 'Category classification failed',
			{ cause: error }
		);
	}
}
