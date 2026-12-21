// Vector retrieval UI stays wired, but no vector backend is connected yet:
// the chunk store commands are gone, so every query resolves to no results.

export interface ChunkInput {
	articleUrl: string;
	chunkText?: string;
	embedding: number[];
	createdAt?: number;
	/** Every category assigned to the article (profile + classifier). */
	category?: string[];
	profileId?: string;
	modelName?: string;
	modelDimensions?: number;
	startOffset?: number;
	endOffset?: number;
}

export interface SearchChunkResult {
	id: string;
	articleUrl: string;
	chunkText: string;
	distance: number;
	/** Every category assigned to the article (profile + classifier). */
	category?: string[];
	profileId?: string;
	modelName?: string;
	modelDimensions?: number;
	startOffset?: number;
	endOffset?: number;
}

export interface SearchChunksParams {
	table: string;
	embedding: number[];
	limit?: number;
	articleUrl?: string;
	/** Chunks whose category list contains any of these ids. */
	category?: string[];
	profileId?: string;
	modelName?: string;
	modelDimensions?: number;
}

export async function indexChunks(table: string, chunks: ChunkInput[]): Promise<number> {
	void table;
	void chunks;
	return 0;
}

export async function searchChunks(params: SearchChunksParams): Promise<SearchChunkResult[]> {
	void params;
	return [];
}

export async function deleteChunksByArticle(table: string, articleUrl: string): Promise<boolean> {
	void table;
	void articleUrl;
	return false;
}

export async function deleteChunk(table: string, id: string): Promise<boolean> {
	void table;
	void id;
	return false;
}

export async function deleteArticleEmbeddings(articleUrl: string): Promise<boolean> {
	void articleUrl;
	return false;
}

export interface FindSimilarChunksOptions {
	table: string;
	queryChunks: string[];
	model?: string;
	limit?: number;
	maxResults?: number;
	excludeArticleUrl?: string;
	maxDistance?: number;
	profileId?: string;
	/** Restrict results to chunks whose category list contains this id. */
	category?: string;
	maxQueryChunks?: number;
}

/**
 * Find chunks similar to the supplied query chunks within an embedding table.
 * No vector backend is connected, so this always resolves to an empty list.
 */
export async function findSimilarChunks(
	options: FindSimilarChunksOptions
): Promise<SearchChunkResult[]> {
	void options;
	return [];
}

export interface RetrieveContextChunksOptions {
	/** Embedding tables to search. */
	tables: string[];
	/** Natural-language query; embedded once and searched against every table. */
	query: string;
	model?: string;
	/** Per-table fetch limit before merging. */
	limit?: number;
	maxDistance?: number;
	maxResults?: number;
	/** Drop results from this article (e.g. "more like this one"). */
	excludeArticleUrl?: string;
	/** Restrict results to one article; unlike `excludeArticleUrl` it is a hard filter. */
	articleUrl?: string;
	/** Restrict results to the articles of one profile (channel/domain id). */
	profileId?: string;
	/** Restrict results to chunks whose category list contains this id. */
	category?: string;
}

/**
 * Retrieve chunks similar to a free-form query across multiple tables.
 * No vector backend is connected, so this always resolves to an empty list.
 */
export async function retrieveContextChunks(
	options: RetrieveContextChunksOptions
): Promise<SearchChunkResult[]> {
	void options;
	return [];
}

/**
 * Stored `chunkText` may carry a heading prefix (`heading\ntext`); strip it
 * for display so tooltips show the readable text after the last newline.
 */
export function displayChunkText(chunkText: string): string {
	if (typeof chunkText !== 'string') return '';
	const parts = chunkText.split('\n');
	return (parts[parts.length - 1] ?? chunkText).trim();
}

/**
 * One tooltip line per matched chunk: `stored text - distance`, chunks
 * without a stored text are skipped.
 */
export function formatSearchChunkTooltip(chunks: SearchChunkResult[]): string {
	return chunks
		.filter((c) => typeof c.chunkText === 'string' && c.chunkText.trim())
		.map((c) => `${displayChunkText(c.chunkText)} - ${c.distance.toFixed(2)}`)
		.join('\n');
}
