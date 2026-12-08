import { getArticleThumbnailByUrl } from '@/stores/webStore';

/**
 * Reactive record of resolved article thumbnails for a URL list. The store
 * already memoizes `getArticleThumbnailByUrl` (in-flight shared, misses cached),
 * so this composable only mirrors those results into state: it never fetches
 * twice for the same URL, and it survives list changes by backfilling only the
 * URLs it has not seen yet.
 *
 * `get(url)` is tri-state: `undefined` = still resolving, `null` = the article
 * has no thumbnail.
 */
export function thumbnailsByUrls(getUrls: () => string[]) {
	let thumbs = $state<Record<string, string | null>>({});

	$effect(() => {
		for (const url of getUrls()) {
			if (url in thumbs) continue;
			void getArticleThumbnailByUrl(url).then((src) => {
				thumbs[url] = src;
			});
		}
	});

	return {
		get(url: string): string | null | undefined {
			return thumbs[url];
		}
	};
}
