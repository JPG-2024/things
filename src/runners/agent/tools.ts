/**
 * Agent tools. The schemas double as instructions: the model writes the search
 * keywords itself, so `search_raw_content`'s description is where the querying
 * policy lives. `createAgentTools` takes injected deps so the logic is testable
 * without Tauri; `AGENT_TOOLS` is the instance the loop uses in the app.
 */
import type { JsonObject, LlamaTool } from '@/lib/utils/inference/llama-completions';
import type {
	ExtractLinksOptions,
	ExtractedArticle,
	ExtractedLink
} from '@/lib/utils/articleExtractor';
import type { RawContentMatch } from '@/lib/utils/rawContent';
import type { CurrentArticleListSnapshot } from '@/stores/currentArticleList';
import { extractArticle, extractLinks } from '@/lib/utils/articleExtractor';
import { readRawContent, searchRawContent } from '@/lib/utils/rawContent';
import { extractValidUrl } from '@/lib/utils/validUrl';

/** A result tied to a concrete article by the tool, never inferred by the model. */
export interface AgentSource {
	url: string;
	title: string | null;
	snippet: string;
	profileId?: string | null;
}

/** Caps of the search/read tools, tunable from Settings → Chat context. */
export interface AgentSearchKnobs {
	/** Raw-context characters kept on each side of a match. */
	contextChars: number;
	/** Total cap of one snippet; the match itself is never cut. */
	snippetCapChars: number;
	/** Articles a search result may list. */
	resultCap: number;
	/** Body characters one `read_raw_content` call returns. */
	readBodyCapChars: number;
	/** Links one `extract_web_links` result may list. */
	linksResultCap: number;
	/** Links one `list_current_articles` call may list. */
	currentListCap: number;
}

export const AGENT_SEARCH_KNOB_DEFAULTS: AgentSearchKnobs = {
	contextChars: 60,
	snippetCapChars: 300,
	resultCap: 15,
	readBodyCapChars: 12_000,
	linksResultCap: 30,
	currentListCap: 30
};

/** Per-call context the loop forwards to every tool execute. */
export interface AgentToolContext {
	knobs?: AgentSearchKnobs;
	currentList?: CurrentArticleListSnapshot | null;
}

export interface ToolResult {
	ok: true;
	text: string;
	sources?: AgentSource[];
}

export interface AgentTool {
	schema: LlamaTool;
	/** One short line for the agent editor; the schema description teaches the model. */
	summary: string;
	execute(args: JsonObject, context?: AgentToolContext): Promise<ToolResult>;
}

export interface QueueTrackDownloadsResult {
	added: string[];
	skipped: string[];
	pendingCount: number;
}

export interface AgentToolDeps {
	searchRawContent(pattern: string, contextChars: number): Promise<RawContentMatch[]>;
	readRawContent(url: string): Promise<string | null>;
	readArticle(url: string): Promise<{ title: string | null; profileId?: string | null } | null>;
	extractLinks(url: string, options?: ExtractLinksOptions): Promise<ExtractedLink[]>;
	extractArticle(url: string): Promise<ExtractedArticle>;
	queueTrackDownloads(urls: string[]): Promise<QueueTrackDownloadsResult>;
}

const MIN_PATTERN_LENGTH = 3;
const SEARCH_MAX_PATTERNS = 3;
const DOWNLOAD_MAX_URLS = 25;

function countChars(text: string): number {
	return Array.from(text).length;
}

function firstChars(text: string, max: number): string {
	const chars = Array.from(text);
	return chars.length <= max ? text : chars.slice(0, max).join('');
}

function lastChars(text: string, max: number): string {
	const chars = Array.from(text);
	return chars.length <= max ? text : chars.slice(-max).join('');
}

/** Caps the snippet around the match; the match itself is never cut. */
function formatSnippet(match: RawContentMatch, snippetCapChars: number): string {
	const matchText = match.matchText ?? '';
	const budget = Math.max(0, snippetCapChars - countChars(matchText));
	const before = lastChars(match.before ?? '', Math.floor(budget / 2));
	const after = firstChars(match.after ?? '', budget - countChars(before));
	return `${before}«${matchText}»${after}`;
}

function normalizePatterns(value: unknown): { patterns: string[]; notes: string[] } {
	if (!Array.isArray(value)) {
		return { patterns: [], notes: ['patterns must be an array of strings'] };
	}

	const patterns: string[] = [];
	const notes: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== 'string') {
			notes.push('non-string pattern ignored');
			continue;
		}
		const pattern = item.trim();
		if (countChars(pattern) < MIN_PATTERN_LENGTH) {
			notes.push(`pattern "${pattern}" shorter than ${MIN_PATTERN_LENGTH} characters ignored`);
			continue;
		}
		const key = pattern.toLocaleLowerCase();
		if (seen.has(key)) {
			notes.push(`duplicate pattern "${pattern}" ignored`);
			continue;
		}
		seen.add(key);
		patterns.push(pattern);
	}
	if (patterns.length > SEARCH_MAX_PATTERNS) {
		notes.push(`only the first ${SEARCH_MAX_PATTERNS} patterns were used`);
		patterns.length = SEARCH_MAX_PATTERNS;
	}
	return { patterns, notes };
}

function normalizeTrackUrls(value: unknown): {
	urls: string[];
	invalid: string[];
	notes: string[];
} {
	if (!Array.isArray(value)) {
		return { urls: [], invalid: [], notes: ['urls must be an array of strings'] };
	}

	const urls: string[] = [];
	const invalid: string[] = [];
	const notes: string[] = [];
	for (const item of value) {
		if (typeof item !== 'string') {
			notes.push('non-string URL ignored');
			continue;
		}
		const trimmed = item.trim();
		if (!trimmed) continue;
		const valid = extractValidUrl(trimmed);
		if (!valid) {
			invalid.push(trimmed);
			continue;
		}
		urls.push(valid);
	}
	if (urls.length > DOWNLOAD_MAX_URLS) {
		notes.push(`only the first ${DOWNLOAD_MAX_URLS} URLs were used`);
		urls.length = DOWNLOAD_MAX_URLS;
	}
	return { urls, invalid, notes };
}

const SEARCH_SCHEMA_HINT =
	'Send {"patterns": ["3+ character term", ...], "require": "any" | "all"} ' +
	'with 1 to 3 patterns; "all" requires the article to contain all of them.';

const currentListSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'list_current_articles',
		description:
			'list_current_articles(offset?) lists the links in the article list the user is currently ' +
			'viewing (the loaded items of the current Articles, Music, Raw, profile or category list). ' +
			'Use it when the user refers to "this list", "these articles", "what is on screen" or asks ' +
			'to download/read links from the current view. Returns http(s) URLs with titles; call ' +
			'list_current_articles again with an offset to read further pages. It does NOT read the ' +
			'pages: use read_raw_content(url) for captured articles or download_tracks(urls) to queue ' +
			'track URLs.',
		parameters: {
			type: 'object',
			properties: {
				offset: {
					type: 'integer',
					minimum: 0,
					description: 'Number of downloadable links to skip before listing (default 0).'
				}
			}
		}
	}
};

const DOWNLOAD_SCHEMA_HINT = `Send {"urls": ["https://…", ...]} with 1 to ${DOWNLOAD_MAX_URLS} http(s) track URLs.`;
const CURRENT_LIST_SCHEMA_HINT = 'Send {} or {"offset": 0} with a non-negative integer offset.';

const searchToolSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'search_raw_content',
		description:
			'search_raw_content(patterns) searches for literal text (case-insensitive) in the ' +
			'bodies of all captured articles. Returns the first matching snippet per article. ' +
			'Send 1 to 3 patterns, each 3+ characters long. Prefer specific literal patterns ' +
			'that appear in the text (proper names, technical terms, concrete phrases) over ' +
			'generic words; generate the patterns yourself from the user question and from ' +
			'what you already found in previous iterations. If you already searched for ' +
			'something, do not repeat identical patterns: refine them. To require an article ' +
			'to contain two concepts at once (for example a brand and a topic), send both as ' +
			'patterns with require: "all": it will only return articles containing ALL the ' +
			'patterns. To search for a contiguous literal phrase, use it as a single pattern.',
		parameters: {
			type: 'object',
			properties: {
				patterns: {
					type: 'array',
					items: { type: 'string' },
					minItems: 1,
					maxItems: SEARCH_MAX_PATTERNS,
					description: 'Literal terms of 3+ characters to search for in the articles.'
				},
				require: {
					type: 'string',
					enum: ['any', 'all'],
					description:
						"'any' (default) returns articles containing at least one pattern; " +
						"'all' returns only those containing every pattern."
				}
			},
			required: ['patterns']
		}
	}
};

const readToolSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'read_raw_content',
		description:
			'read_raw_content(url) returns the full saved body of a captured article. ' +
			'Use it after search_raw_content to read a promising article. The URL must be ' +
			'one of those returned by the search.',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'Exact article URL, as it appears in the results.'
				}
			},
			required: ['url']
		}
	}
};

const linksToolSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'extract_web_links',
		description:
			'extract_web_links(url, sameDomain?, containerSelector?) extracts links from a live ' +
			'web page (not from the library). Use it to discover related pages when the user ' +
			'asks for more sources, when the library does not cover the topic, or when the ' +
			'user gives a URL and asks what is around it. By default (sameDomain: true) it ' +
			'returns only http(s) links from the same host (www. counts as the same domain); ' +
			'pass sameDomain: false to include links from other domains. Pass a CSS ' +
			'containerSelector (e.g. "#main", ".article-body") to collect only anchors inside ' +
			'the matching containers. Returns a list of URLs with their descriptions; it does ' +
			'NOT read those pages: to read one, call read_web_page(url) afterwards.',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'http(s) URL of the page to extract links from.'
				},
				sameDomain: {
					type: 'boolean',
					description:
						'When true (default), only returns links from the same domain as the page. ' +
						'false includes links from any domain.'
				},
				containerSelector: {
					type: 'string',
					description:
						'Optional CSS selector (e.g. "#main", ".article-body") scoping collection ' +
						'to anchors inside the matching containers.'
				}
			},
			required: ['url']
		}
	}
};

const readWebSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'read_web_page',
		description:
			'read_web_page(url) reads a live web page and returns its content as markdown, ' +
			'even if it is not captured in the library. Use it after extract_web_links to ' +
			'read a discovered page, or when the user gives a URL that is not in the ' +
			'library. For already captured articles prefer read_raw_content: it reads the ' +
			'saved body without re-rendering the page.',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'http(s) URL of the page to read.'
				}
			},
			required: ['url']
		}
	}
};

const downloadTracksSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'download_tracks',
		description:
			"download_tracks(urls) adds track URLs to the user's Downloads queue. It does NOT " +
			'start downloading: tracks stay pending until the user presses "Download All" in ' +
			'the Downloads panel. Use it only when the user explicitly asks to download one or ' +
			'more tracks or audio URLs. Pass direct http(s) URLs (for example YouTube video ' +
			'links). Duplicates already in the queue are skipped. The current download folder ' +
			'and playlist/URL-param settings apply.',
		parameters: {
			type: 'object',
			properties: {
				urls: {
					type: 'array',
					items: { type: 'string', format: 'uri' },
					minItems: 1,
					maxItems: DOWNLOAD_MAX_URLS,
					description: 'http(s) URLs of the tracks to queue for download.'
				}
			},
			required: ['urls']
		}
	}
};

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createAgentTools(deps: AgentToolDeps): Record<string, AgentTool> {
	const searchRaw: AgentTool = {
		schema: searchToolSchema,
		summary: 'Searches for literal text in the bodies of captured articles.',
		execute: async (args, context) => {
			const { patterns, notes } = normalizePatterns(args.patterns);
			if (patterns.length === 0) {
				return {
					ok: true,
					text: ['No valid patterns.', ...notes, SEARCH_SCHEMA_HINT].join('\n')
				};
			}

			const requireMode = args.require ?? 'any';
			if (requireMode !== 'any' && requireMode !== 'all') {
				return {
					ok: true,
					text:
						`require must be "any" or "all" (received: ${String(args.require)}). ` +
						SEARCH_SCHEMA_HINT
				};
			}
			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;

			const counts: Array<{ pattern: string; count: number }> = [];
			const byUrl = new Map<string, RawContentMatch>();
			const snippetsByUrl = new Map<string, string[]>();
			for (const pattern of patterns) {
				const matches = await deps.searchRawContent(pattern, knobs.contextChars);
				counts.push({ pattern, count: matches.length });
				for (const match of matches) {
					if (!byUrl.has(match.url)) byUrl.set(match.url, match);
					const snippets = snippetsByUrl.get(match.url) ?? [];
					snippets.push(formatSnippet(match, knobs.snippetCapChars));
					snippetsByUrl.set(match.url, snippets);
				}
			}

			const byRecency = (a: RawContentMatch, b: RawContentMatch) =>
				(b.article?.createdAt ?? 0) - (a.article?.createdAt ?? 0);
			// One snippet per pattern per URL: a URL with all of them is the
			// client-side intersection (the Rust command matches one pattern at a time).
			const articles =
				requireMode === 'all'
					? [...byUrl.values()]
							.filter((match) => (snippetsByUrl.get(match.url)?.length ?? 0) >= patterns.length)
							.sort(byRecency)
					: [...byUrl.values()].sort(byRecency);
			const rawTotal = counts.reduce((sum, entry) => sum + entry.count, 0);
			const shown = articles.slice(0, knobs.resultCap);
			const capped = articles.length > knobs.resultCap;
			const header =
				requireMode === 'all'
					? `${capped ? `${shown.length} of ${articles.length}` : articles.length} ` +
						`articles contain all patterns (out of ${rawTotal} matches per pattern)` +
						`${capped ? ' (cap applied)' : ''}.`
					: `${capped ? `${shown.length} of ${rawTotal}` : rawTotal} matches` +
						`${capped ? ' (cap applied)' : ''}. Articles with a match: ${articles.length}.`;
			const breakdown = counts.map((entry) => `"${entry.pattern}" → ${entry.count}`).join(' | ');
			const lines = shown.map((match) => {
				const snippets = snippetsByUrl.get(match.url) ?? [];
				const detail =
					requireMode === 'all'
						? snippets.map((snippet, i) => `  "${patterns[i]}": ${snippet}`).join('\n')
						: `  ${formatSnippet(match, knobs.snippetCapChars)}`;
				return (
					`- ${match.url || '(unknown url)'} — ${match.article?.title || '(untitled)'}\n` + detail
				);
			});

			return {
				ok: true,
				text: [
					header,
					`Patterns: ${breakdown}`,
					...(notes.length ? [`Notes: ${notes.join('; ')}`] : []),
					'',
					...lines,
					'',
					'Search again with more specific patterns, or read an article with read_raw_content(url)?'
				].join('\n'),
				sources: shown.map((match) => ({
					url: match.url,
					title: match.article?.title ?? null,
					snippet:
						requireMode === 'all'
							? (snippetsByUrl.get(match.url) ?? [])
									.map((snippet, i) => `"${patterns[i]}": ${snippet}`)
									.join(' | ')
							: formatSnippet(match, knobs.snippetCapChars),
					profileId: match.article?.profile ?? null
				}))
			};
		}
	};

	const readRaw: AgentTool = {
		schema: readToolSchema,
		summary: 'Returns the saved body of a captured article.',
		execute: async (args, context) => {
			if (typeof args.url !== 'string' || !args.url.trim()) {
				return {
					ok: true,
					text: `Missing article URL. Send {"url": "https://…"}.`
				};
			}
			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const body = await deps.readRawContent(args.url);
			if (body === null) {
				return { ok: true, text: `No saved body for that URL: ${args.url}` };
			}
			const article = await deps.readArticle(args.url);
			const header = `Source: ${args.url}${article?.title ? ` — ${article.title}` : ''}\n`;
			const source: AgentSource = {
				url: args.url,
				title: article?.title ?? null,
				snippet: firstChars(body, knobs.snippetCapChars),
				profileId: article?.profileId ?? null
			};
			const total = countChars(body);
			if (total <= knobs.readBodyCapChars) {
				return { ok: true, text: header + body, sources: [source] };
			}
			return {
				ok: true,
				text:
					header +
					firstChars(body, knobs.readBodyCapChars) +
					`\n[truncated: ${total} chars; use search_raw_content with more specific patterns to narrow it down]`,
				sources: [source]
			};
		}
	};

	const extractPageLinks: AgentTool = {
		schema: linksToolSchema,
		summary: 'Extracts links from a live web page (same domain by default).',
		execute: async (args, context) => {
			const url = typeof args.url === 'string' ? args.url.trim() : '';
			if (!url) {
				return {
					ok: true,
					text: 'Missing page URL. Send {"url": "https://…"}.'
				};
			}
			const sameDomain = args.sameDomain !== false;
			const scope = sameDomain ? ' from the same domain' : '';
			const containerSelector =
				typeof args.containerSelector === 'string' ? args.containerSelector.trim() : '';

			let links: ExtractedLink[];
			try {
				links = await deps.extractLinks(url, {
					sameDomain,
					...(containerSelector ? { containerSelector } : {})
				});
			} catch (error) {
				return {
					ok: true,
					text: `Could not extract links from ${url}: ${errorText(error)}`
				};
			}

			if (links.length === 0) {
				return {
					ok: true,
					text: sameDomain
						? `No links from the same domain found on ${url}.`
						: `No links found on ${url}.`
				};
			}

			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const shown = links.slice(0, knobs.linksResultCap);
			const capped = links.length > knobs.linksResultCap;
			const header =
				`${capped ? `${shown.length} of ${links.length}` : links.length} links` +
				`${scope}${capped ? ' (cap applied)' : ''}.`;
			const lines = shown.map(
				(link) => `- ${link.url} — ${link.description || '(no description)'}`
			);

			return {
				ok: true,
				text: [
					header,
					'',
					...lines,
					'',
					'To read one of these pages, use read_web_page(url).'
				].join('\n')
			};
		}
	};

	const readWeb: AgentTool = {
		schema: readWebSchema,
		summary: 'Reads a live web page as markdown.',
		execute: async (args, context) => {
			const url = typeof args.url === 'string' ? args.url.trim() : '';
			if (!url) {
				return {
					ok: true,
					text: 'Missing page URL. Send {"url": "https://…"}.'
				};
			}

			let article: ExtractedArticle;
			try {
				article = await deps.extractArticle(url);
			} catch (error) {
				return { ok: true, text: `Could not read ${url}: ${errorText(error)}` };
			}

			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const header = `Source: ${url}${article.title ? ` — ${article.title}` : ''}\n`;
			const source: AgentSource = {
				url,
				title: article.title,
				snippet: firstChars(article.content, knobs.snippetCapChars)
			};
			const total = countChars(article.content);
			if (total <= knobs.readBodyCapChars) {
				return { ok: true, text: header + article.content, sources: [source] };
			}
			return {
				ok: true,
				text:
					header +
					firstChars(article.content, knobs.readBodyCapChars) +
					`\n[truncated: ${total} chars; request a specific section if you need the rest]`,
				sources: [source]
			};
		}
	};

	const listCurrentArticles: AgentTool = {
		schema: currentListSchema,
		summary: 'Lists the links in the article list the user is currently viewing.',
		execute: async (args, context) => {
			let offset = 0;
			if (args.offset !== undefined) {
				if (typeof args.offset !== 'number' || !Number.isInteger(args.offset) || args.offset < 0) {
					return {
						ok: true,
						text: `offset must be a non-negative integer. ${CURRENT_LIST_SCHEMA_HINT}`
					};
				}
				offset = args.offset;
			}

			const list = context?.currentList;
			if (!list) {
				return {
					ok: true,
					text: 'No current article list is available in this chat.'
				};
			}

			const seen = new Set<string>();
			const downloadable: Array<{ url: string; title: string | null }> = [];
			for (const item of list.items) {
				const valid = extractValidUrl(item.url);
				if (!valid || seen.has(valid)) continue;
				seen.add(valid);
				downloadable.push({ url: valid, title: item.title });
			}

			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const loadedLabel = list.items.length === 1 ? 'article' : 'articles';
			const linkLabel = downloadable.length === 1 ? 'link' : 'links';
			const moreLoaded = list.hasMore ? ', more items exist beyond the loaded window' : '';
			const header =
				`Current list "${list.label}": ${list.items.length} loaded ${loadedLabel}${moreLoaded}; ` +
				`${downloadable.length} downloadable http(s) ${linkLabel}.`;

			if (downloadable.length === 0) {
				return {
					ok: true,
					text: [
						header,
						list.items.length > 0
							? 'None of the loaded articles has an http(s) URL usable by download_tracks.'
							: 'The current list has no articles.'
					].join('\n')
				};
			}

			if (offset >= downloadable.length) {
				return {
					ok: true,
					text: `Offset ${offset} is past the end of the ${downloadable.length} downloadable links.`
				};
			}

			const cap = Math.max(1, knobs.currentListCap);
			const shown = downloadable.slice(offset, offset + cap);
			const end = offset + shown.length;
			const remaining = downloadable.length - end;
			const lines = shown.map((item) => `- ${item.url} — ${item.title?.trim() || '(untitled)'}`);

			return {
				ok: true,
				text: [
					header,
					`Showing ${offset + 1}-${end} of ${downloadable.length}.`,
					'',
					...lines,
					'',
					...(remaining > 0
						? [`More links available: call list_current_articles with {"offset": ${end}}.`]
						: []),
					'Use download_tracks(urls) to queue tracks (1 to 25 per call). ' +
						'Use read_raw_content(url) to read a captured article.'
				].join('\n')
			};
		}
	};

	const downloadTracks: AgentTool = {
		schema: downloadTracksSchema,
		summary: 'Queues track URLs in the Downloads queue (does not start downloading).',
		execute: async (args) => {
			const { urls, invalid, notes } = normalizeTrackUrls(args.urls);
			if (urls.length === 0) {
				return {
					ok: true,
					text: [
						'No valid track URLs.',
						...(invalid.length ? [`Invalid URLs ignored: ${invalid.join(', ')}`] : []),
						...notes,
						DOWNLOAD_SCHEMA_HINT
					].join('\n')
				};
			}

			let result: QueueTrackDownloadsResult;
			try {
				result = await deps.queueTrackDownloads(urls);
			} catch (error) {
				return { ok: true, text: `Could not queue downloads: ${errorText(error)}` };
			}

			const trackWord = result.added.length === 1 ? 'track' : 'tracks';
			return {
				ok: true,
				text: [
					`${result.added.length} ${trackWord} queued (${result.pendingCount} pending in queue).`,
					...(result.added.length
						? [`Queued:\n${result.added.map((url) => `- ${url}`).join('\n')}`]
						: []),
					...(result.skipped.length
						? [`Already in queue:\n${result.skipped.map((url) => `- ${url}`).join('\n')}`]
						: []),
					...(invalid.length ? [`Invalid URLs ignored: ${invalid.join(', ')}`] : []),
					...(notes.length ? [`Notes: ${notes.join('; ')}`] : []),
					'',
					'Downloads were queued but not started. Press "Download All" in the Downloads panel to start them.'
				].join('\n')
			};
		}
	};

	return {
		[searchRaw.schema.function.name]: searchRaw,
		[readRaw.schema.function.name]: readRaw,
		[extractPageLinks.schema.function.name]: extractPageLinks,
		[readWeb.schema.function.name]: readWeb,
		[listCurrentArticles.schema.function.name]: listCurrentArticles,
		[downloadTracks.schema.function.name]: downloadTracks
	};
}

export const AGENT_TOOLS: Record<string, AgentTool> = createAgentTools({
	searchRawContent: (pattern: string, contextChars: number) =>
		searchRawContent(pattern, { contextChars }),
	readRawContent,
	readArticle: async (url) => {
		const { getArticleByUrl } = await import('@/stores/webStore');
		return getArticleByUrl(url);
	},
	extractLinks,
	extractArticle,
	queueTrackDownloads: async (urls) => {
		const { musicState } = await import('@/stores/musicStore.svelte');
		const { added, skipped } = musicState.addToQueue(urls);
		return { added, skipped, pendingCount: musicState.pendingCount };
	}
});
