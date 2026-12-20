/**
 * Minimal shape needed to rank category matches. Structurally compatible with
 * `CategorySimilarityResult`, kept local so this module stays free of any
 * runtime dependency and can be unit tested in isolation.
 */
export type RankableExemplarMatch = {
	categoryId: string;
	distance: number;
};

export const SAMPLE_TEXT_MAX_LENGTH = 4000;
export const EMPTY_SAMPLE_TEXT_ERROR = 'Sample text is empty';

export type NormalizedSampleText =
	| { ok: true; text: string; textNorm: string }
	| { ok: false; error: string };

/**
 * Canonical sample text: trim, collapse every whitespace run (including line
 * breaks) to one space, reject empty and cap the length. `textNorm` is the
 * case-insensitive dedupe key used by the backend.
 */
export function normalizeSampleText(raw: string): NormalizedSampleText {
	const text = (typeof raw === 'string' ? raw : '').replace(/\s+/g, ' ').trim();
	if (!text) return { ok: false, error: EMPTY_SAMPLE_TEXT_ERROR };
	if (text.length > SAMPLE_TEXT_MAX_LENGTH) {
		return {
			ok: false,
			error: `Sample text is too long (max ${SAMPLE_TEXT_MAX_LENGTH} characters)`
		};
	}
	return { ok: true, text, textNorm: text.toLowerCase() };
}

/**
 * Canonical document text for an article: `title + summary`, with collapsed
 * whitespace, capped to the sample text limit. Shared by the "use this article
 * as example" action and the document query view so both embeddings are
 * produced from the same representation.
 */
export function buildArticleDocumentText(title?: string | null, summary?: string | null): string {
	const resolvedTitle = typeof title === 'string' ? title.trim() : '';
	const resolvedSummary = typeof summary === 'string' ? summary.trim() : '';
	const compact = [resolvedTitle, resolvedSummary]
		.filter(Boolean)
		.join(' ')
		.replace(/\s+/g, ' ')
		.trim();

	if (compact.length <= SAMPLE_TEXT_MAX_LENGTH) return compact;
	return compact.slice(0, SAMPLE_TEXT_MAX_LENGTH).trim();
}

/**
 * Query views for category classification: one document view (`title +
 * summary`) plus one view per unique entity name. Empty views are skipped and
 * duplicates are collapsed.
 */
export function buildCategoryQueryViews(params: {
	title?: string | null;
	summary?: string | null;
	entities?: Array<{ name?: unknown }> | null;
}): string[] {
	const views: string[] = [];
	const seen = new Set<string>();

	const documentText = buildArticleDocumentText(params.title, params.summary);
	if (documentText) {
		views.push(documentText);
		seen.add(documentText);
	}

	const entities = Array.isArray(params.entities) ? params.entities : [];
	for (const entity of entities) {
		const name = typeof entity?.name === 'string' ? entity.name.trim() : '';
		if (!name || seen.has(name)) continue;
		seen.add(name);
		views.push(name);
	}

	return views;
}

/**
 * Collapse raw matches to the best similarity per category, then filter by
 * `minSimilarity` and keep the `topN` categories by descending similarity.
 *
 * When `margin` is set, the winner must beat the runner-up by at least that
 * delta; otherwise the result is ambiguous and an empty list is returned (no
 * assignment) so a near tie does not flip a category around. Pure so this rule
 * can be tested without the embeddings backend.
 */
export function rankExemplarMatches(
	results: RankableExemplarMatch[],
	options: { topN: number; minSimilarity: number; margin?: number }
): string[] {
	const bestByCategory = new Map<string, number>();
	for (const result of results) {
		const similarity = 1 - result.distance;
		const current = bestByCategory.get(result.categoryId);
		if (current === undefined || similarity > current) {
			bestByCategory.set(result.categoryId, similarity);
		}
	}

	const ranked = [...bestByCategory.entries()]
		.filter(([, similarity]) => similarity >= options.minSimilarity)
		.sort((a, b) => b[1] - a[1]);

	if (ranked.length === 0) return [];

	const margin = options.margin ?? 0;
	if (margin > 0 && ranked.length > 1 && ranked[0][1] - ranked[1][1] < margin) {
		return [];
	}

	return ranked.slice(0, options.topN).map(([categoryId]) => categoryId);
}
