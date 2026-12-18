import { normalizeTitle } from '@/runners/shared/articleTitle';

/**
 * Gate for the watch-page info scrape.
 *
 * The scrape only runs for a fresh capture or a forced refresh, and never
 * when a title is already stored (the article was processed) or supplied by
 * the caller (the channel scrape already produced one).
 */
export function shouldScrapeVideoInfo(params: {
	storedTitle?: string | null;
	callerTitle?: string | null;
	hasExisting: boolean;
	force: boolean;
}): boolean {
	if (normalizeTitle(params.storedTitle)) return false;
	if (normalizeTitle(params.callerTitle)) return false;
	return !params.hasExisting || params.force;
}
