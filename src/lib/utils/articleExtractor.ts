/**
 * Article extraction through the app's Rust backend.
 *
 * `extract_web_article` returns the article body as markdown plus its title.
 * `extract_web_links` returns the same-domain links of a page with a
 * description. The backend renders the page in headless Chromium, owns the
 * SSRF guard and does the link filtering, so this module only calls the
 * commands and maps their results.
 */
import { invoke } from '@tauri-apps/api/core';

export interface ExtractedArticle {
	/** Page title, or `null` when the extractor could not find one. */
	title: string | null;
	/** Article body as markdown. */
	content: string;
	/** Metadata image of the page (og:image, twitter:image, JSON-LD) as an
	 * absolute URL, or `null` when the page declares none. */
	image: string | null;
}

export interface ExtractedLink {
	/** Absolute http(s) URL of a link on the page. */
	url: string;
	/** Anchor text (or its title/aria-label/img-alt fallback), or `null`. */
	description: string | null;
}

export async function extractArticle(url: string): Promise<ExtractedArticle> {
	const result = await invoke<ExtractedArticle>('extract_web_article', { url });

	const content = typeof result?.content === 'string' ? result.content : '';
	if (!content.trim()) {
		throw new Error(`Web extractor returned no content for ${url}`);
	}

	const title = typeof result.title === 'string' ? result.title.trim() : '';
	const image = typeof result.image === 'string' ? result.image.trim() : '';

	return { title: title || null, content, image: image || null };
}

export interface ExtractLinksOptions {
	/** Restrict results to the page's host (`www.` counts as the same domain). Defaults to `true`. */
	sameDomain?: boolean;
	/** CSS selector (e.g. `#main`, `.content`) limiting collection to anchors inside matching elements. */
	containerSelector?: string;
}

export async function extractLinks(
	url: string,
	options?: ExtractLinksOptions
): Promise<ExtractedLink[]> {
	const containerSelector = options?.containerSelector?.trim();
	const result = await invoke<ExtractedLink[]>('extract_web_links', {
		url,
		sameDomain: options?.sameDomain ?? true,
		...(containerSelector ? { containerSelector } : {})
	});
	if (!Array.isArray(result)) {
		throw new Error(`Link extractor returned an unexpected result for ${url}`);
	}

	return result
		.filter(
			(link): link is ExtractedLink => typeof link?.url === 'string' && link.url.trim() !== ''
		)
		.map((link) => {
			const description = typeof link.description === 'string' ? link.description.trim() : '';
			return { url: link.url, description: description || null };
		});
}
