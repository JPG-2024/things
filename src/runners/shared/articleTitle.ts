/**
 * Title precedence across the pipeline.
 *
 * A stored title means the article was already processed: it is final and
 * never replaced by a later scrape or LLM generation. Without one, a fresh
 * scrape wins over caller/source fallbacks; inference is only the last resort
 * handled by the runner.
 */
export function normalizeTitle(value: string | null | undefined): string | null {
	const trimmed = value?.trim();
	return trimmed ? trimmed : null;
}

export function resolveArticleTitle(params: {
	storedTitle?: string | null;
	scrapedTitle?: string | null;
	fallbackTitle?: string | null;
}): string | null {
	return (
		normalizeTitle(params.storedTitle) ??
		normalizeTitle(params.scrapedTitle) ??
		normalizeTitle(params.fallbackTitle)
	);
}
