/**
 * Pasting a url.
 *
 * The queue lives in the article manager: there is a single notion of "urls
 * waiting to be processed".
 */
import { goto } from '$app/navigation';
import { viewState } from '@/stores/viewStore.svelte';
import { articleManager } from '@/runners/articleManager.svelte';
import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
import { tabAnimationStore } from '@/stores/tabAnimationStore.svelte';
import { urlRouter } from '@/lib/urlRouter/urlRouter';
import { extractUrlList, navigate } from '@/lib/utils/url';
import { playCoinSound, playCoinLostSound } from '@/lib/utils/coinSound';
import { RAW_PROCESS_LIMIT } from '@/constants';

const HTTP_URL_REGEX = /^https?:\/\/\S+$/i;
const CATEGORY_ROUTE_REGEX = /^\/category\/[^/]+$/;

export function extractValidUrl(value: string): string | null {
	const trimmedValue = value.trim();

	if (!trimmedValue || !HTTP_URL_REGEX.test(trimmedValue)) {
		return null;
	}

	try {
		const parsedUrl = new URL(trimmedValue);
		if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
			return null;
		}

		return parsedUrl.toString();
	} catch {
		return null;
	}
}

type HandlePasteUrlOptions = {
	replaceState?: boolean;
	/** Overrides `captureOnlyOnPaste` for an explicit one-shot capture. */
	forceCaptureOnly?: boolean;
};

/**
 * Brings the article list into view after a capture that did not navigate.
 * On the dashboard this is only a tab change, so the page never reloads the
 * list underneath the just-enqueued card.
 */
function focusArticleView(): void {
	const pathname = typeof window === 'undefined' ? '/' : window.location.pathname;
	// A category page is a valid capture target: its own filter tags the url
	// and the user must stay there to see the card appear.
	if (CATEGORY_ROUTE_REGEX.test(pathname)) return;

	if (viewState.activeProfileArticleTab !== 'articles') {
		tabAnimationStore.recordTabChange('articles');
		viewState.activeProfileArticleTab = 'articles';
	}
	if (pathname !== '/') void goto('/');
}

/** Enqueues one link of a batch in the mode the active capture rule calls for. */
function enqueueCapturedUrl(url: string, captureOnly: boolean): void {
	articleManager.enqueue(url, captureOnly ? { mode: 'metadata' } : {});
}

async function handleValidUrl(
	url: string,
	{ replaceState, captureOnly }: { replaceState: boolean; captureOnly: boolean }
): Promise<void> {
	if (viewState.processingUrl) return;

	playCoinSound();
	viewState.processingUrl = true;
	try {
		// Capture-only keeps the user where they are: the card is captured in
		// the background and analysed when it is opened. The manager repaints
		// the lists when the queue drains.
		if (captureOnly) {
			enqueueCapturedUrl(url, true);
			focusArticleView();
			return;
		}

		navigate(`/youtube/${encodeURIComponent(url)}`, { replaceState });
		await urlRouter(url);
		articleCacheStore.invalidate();
	} finally {
		viewState.processingUrl = false;
	}
}

export async function handlePasteUrl(
	content: string,
	{ replaceState = false, forceCaptureOnly = false }: HandlePasteUrlOptions = {}
): Promise<void> {
	const urlList = extractUrlList(content);

	if (urlList.length > 1) {
		// Several urls: the first one is processed, the rest are queued.
		const [firstUrl, ...restUrls] = urlList;
		const captureOnly = forceCaptureOnly || viewState.captureOnlyOnPaste;
		restUrls.forEach((url) => enqueueCapturedUrl(url, captureOnly));
		await handleValidUrl(firstUrl, { replaceState, captureOnly });
		return;
	}

	const validUrl = extractValidUrl(content);

	if (validUrl) {
		await handleValidUrl(validUrl, {
			replaceState,
			captureOnly: forceCaptureOnly || viewState.captureOnlyOnPaste
		});
		return;
	}

	const trimmed = content.trim();
	if (!trimmed || trimmed.length < RAW_PROCESS_LIMIT) return;

	viewState.processingUrl = true;
	const rawId = `raw-${Date.now()}`;

	try {
		viewState.url = rawId;
		viewState.loading = true;
		viewState.loaded = false;
		navigate(`/raw/${rawId}`, { replaceState });
		await urlRouter(rawId, { rawText: trimmed });
		articleCacheStore.invalidate();
	} finally {
		playCoinLostSound();
		// `loaded` is raised by the manager when the raw analysis ends; the
		// topbar sweep must not fire at paste time.
		viewState.loading = false;
		viewState.processingUrl = false;
	}
}
