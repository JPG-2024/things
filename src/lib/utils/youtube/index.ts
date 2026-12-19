export const YOUTUBE_THUMBNAIL_QUALITIES = [
	'default',
	'medium',
	'high',
	'standard',
	'maxres'
] as const;

export type YouTubeThumbnailQuality = (typeof YOUTUBE_THUMBNAIL_QUALITIES)[number];

export function isYouTubeThumbnailQuality(value: string): value is YouTubeThumbnailQuality {
	return (YOUTUBE_THUMBNAIL_QUALITIES as readonly string[]).includes(value);
}

/**
 * Extracts the YouTube video id out of any of its URL shapes.
 */
export function youTubeVideoId(url: string): string | null {
	try {
		const parsed = new URL(url);
		const host = parsed.hostname;
		const isYouTubeHost =
			host === 'youtube.com' ||
			host.endsWith('.youtube.com') ||
			host === 'youtu.be' ||
			host.endsWith('.youtu.be');
		if (!isYouTubeHost) return null;

		const fromQuery = parsed.searchParams.get('v');
		if (fromQuery) return fromQuery;

		const segments = parsed.pathname.split('/').filter(Boolean);
		if (parsed.hostname.endsWith('youtu.be') && segments[0]) return segments[0];
		if (segments[0] === 'shorts' && segments[1]) return segments[1];
		if (segments[0] === 'live' && segments[1]) return segments[1];
		if (segments[0] === 'embed' && segments[1]) return segments[1];
	} catch {
		return null;
	}
	return null;
}

export function isYouTubeUrl(url: string | null | undefined): boolean {
	return typeof url === 'string' && youTubeVideoId(url) !== null;
}

/**
 * Returns a canonical YouTube video URL containing only the video id.
 * Strips tracking params (?si=, ?list=, ?t=, ?pp=, ...) that would otherwise
 * produce duplicate articles for the same video.
 */
export function normalizeYouTubeUrl(url: string): string {
	const videoId = youTubeVideoId(url);
	return videoId ? `https://www.youtube.com/watch?v=${videoId}` : url;
}

export function getYouTubeThumbnailUrl(
	videoId: string,
	quality: YouTubeThumbnailQuality = 'medium'
): string {
	const qualityMap: Record<YouTubeThumbnailQuality, string> = {
		default: 'default.jpg',
		medium: 'mqdefault.jpg',
		high: 'hqdefault.jpg',
		standard: 'sddefault.jpg',
		maxres: 'maxresdefault.jpg'
	};
	return `https://i.ytimg.com/vi/${videoId}/${qualityMap[quality]}`;
}

/**
 * Picks a random YouTube article from `articles`, excluding the video already
 * playing (`currentUrl`). Non-YouTube rows are skipped because the floating
 * player cannot play them. Uniform over the candidates, not a capped page.
 */
export function pickRandomVideoCandidate<T extends { url: string | null }>(
	articles: T[],
	currentUrl: string
): T | null {
	const currentVideoId = youTubeVideoId(currentUrl);
	const candidates = articles.filter((article) => {
		if (!article.url) return false;
		const videoId = youTubeVideoId(article.url);
		return videoId !== null && videoId !== currentVideoId;
	});

	if (candidates.length === 0) return null;
	return candidates[Math.floor(Math.random() * candidates.length)];
}

/**
 * True when a relayed player event reports `ENDED` (`onStateChange` + info 0).
 * Accepts the raw `postMessage` payload or an already-parsed object.
 */
export function isYouTubeEndedEvent(data: unknown): boolean {
	let payload = data;
	if (typeof payload === 'string') {
		try {
			payload = JSON.parse(payload);
		} catch {
			return false;
		}
	}

	return (
		typeof payload === 'object' &&
		payload !== null &&
		(payload as { event?: unknown }).event === 'onStateChange' &&
		(payload as { info?: unknown }).info === 0
	);
}

/**
 * Builds a canonical YouTube profile/channel URL from a handle, path, or full URL.
 * YoutubeVideoInfo.profile is now a handle like `@syntaxfm` (from `https://www.youtube.com/@syntaxfm`),
 * so the scrape path the Rust scraper expects (`scrape_youtube_profile`) is the
 * URL's pathname. This helper bridges the two and remains backwards-compatible
 * with cached full URLs.
 */
export function buildYouTubeProfileUrl(handleOrUrl: string): string {
	const v = handleOrUrl.trim();
	if (!v) throw new Error('buildYouTubeProfileUrl: empty handleOrUrl');
	if (v.startsWith('http://') || v.startsWith('https://')) return v;
	// Already a path-like identifier (handle or channel prefix)
	if (
		v.startsWith('@') ||
		v.startsWith('channel/') ||
		v.startsWith('c/') ||
		v.startsWith('user/')
	) {
		return `https://www.youtube.com/${v}`;
	}
	// Bare handle without @ (legacy)
	return `https://www.youtube.com/@${v.replace(/^@/, '')}`;
}

/** Formats seconds as `M:SS` (or `H:MM:SS` past an hour). */
export function formatYouTubeTimestamp(totalSeconds: number): string {
	const total = Math.max(0, Math.floor(totalSeconds));
	const hours = Math.floor(total / 3600);
	const minutes = Math.floor((total % 3600) / 60);
	const seconds = total % 60;
	const pad = (value: number) => value.toString().padStart(2, '0');
	return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}
