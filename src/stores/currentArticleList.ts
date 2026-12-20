import type { ArticleRecord } from '@/stores/webStore';

export interface CurrentArticleListEntry {
	url: string;
	title: string | null;
}

export interface CurrentArticleListSnapshot {
	label: string;
	hasMore: boolean;
	items: CurrentArticleListEntry[];
}

export interface CurrentArticleListSource {
	label: () => string;
	hasMore: () => boolean;
	items: () => ArticleRecord[];
}

interface RegisteredCurrentList {
	owner: symbol;
	source: CurrentArticleListSource;
}

let registered: RegisteredCurrentList | null = null;

/**
 * Registers the mounted ArticleList as the live "current list". Only getters
 * are kept, so the store never mirrors the list while the user browses.
 */
export function registerCurrentArticleList(source: CurrentArticleListSource): () => void {
	const owner = Symbol('current-article-list');
	registered = { owner, source };
	return () => {
		if (registered?.owner === owner) registered = null;
	};
}

/**
 * Copies the live list as a compact URL/title projection when a chat turn
 * starts, before navigating away from the view that owns the list.
 */
export function captureCurrentArticleList(): CurrentArticleListSnapshot | null {
	const active = registered;
	if (!active) return null;

	const seen = new Set<string>();
	const items: CurrentArticleListEntry[] = [];
	for (const article of active.source.items()) {
		const url = typeof article.url === 'string' ? article.url.trim() : '';
		if (!url || seen.has(url)) continue;
		seen.add(url);
		items.push({ url, title: article.title ?? null });
	}

	return {
		label: active.source.label(),
		hasMore: active.source.hasMore(),
		items
	};
}
