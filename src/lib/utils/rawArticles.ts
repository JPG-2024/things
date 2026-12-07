/**
 * Raw-text articles.
 *
 * A pasted body of text becomes an article whose "url" is a generated id
 * (`raw-<timestamp>`): there is no page to fetch, so the id doubles as the url
 * everywhere (route `/raw/<id>`, `raw_content/<sha256(id)>.txt`).
 *
 * Kept in its own module so the list query (`url LIKE 'raw-%'` in
 * `web_store.rs`), the source classifier and the grid can share one rule.
 */
export const RAW_ARTICLE_URL_PREFIX = 'raw-';

/** True for articles created by pasting text instead of a url. */
export function isRawArticleUrl(url: string | null | undefined): boolean {
	return typeof url === 'string' && url.startsWith(RAW_ARTICLE_URL_PREFIX);
}
