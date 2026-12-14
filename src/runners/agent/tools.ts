/**
 * Agent tools. The schemas double as instructions: the model writes the search
 * keywords itself, so `search_raw_content`'s description is where the querying
 * policy lives. `createAgentTools` takes injected deps so the logic is testable
 * without Tauri; `AGENT_TOOLS` is the instance the loop uses in the app.
 */
import type { JsonObject, LlamaTool } from '@/lib/utils/inference/llama-completions';
import type { ExtractedArticle, ExtractedLink } from '@/lib/utils/articleExtractor';
import type { RawContentMatch } from '@/lib/utils/rawContent';
import { extractArticle, extractLinks } from '@/lib/utils/articleExtractor';
import { readRawContent, searchRawContent } from '@/lib/utils/rawContent';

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
}

export const AGENT_SEARCH_KNOB_DEFAULTS: AgentSearchKnobs = {
	contextChars: 60,
	snippetCapChars: 300,
	resultCap: 15,
	readBodyCapChars: 12_000,
	linksResultCap: 30
};

/** Per-call context the loop forwards to every tool execute. */
export interface AgentToolContext {
	knobs?: AgentSearchKnobs;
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

export interface AgentToolDeps {
	searchRawContent(pattern: string, contextChars: number): Promise<RawContentMatch[]>;
	readRawContent(url: string): Promise<string | null>;
	readArticle(url: string): Promise<{ title: string | null; profileId?: string | null } | null>;
	extractLinks(url: string): Promise<ExtractedLink[]>;
	extractArticle(url: string): Promise<ExtractedArticle>;
}

const MIN_PATTERN_LENGTH = 3;
const SEARCH_MAX_PATTERNS = 3;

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

const SEARCH_SCHEMA_HINT =
	'Envía {"patterns": ["término de 3+ caracteres", ...], "require": "any" | "all"} ' +
	'con entre 1 y 3 patrones; "all" exige que el artículo contenga todos ellos.';

const searchToolSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'search_raw_content',
		description:
			'search_raw_content(patterns) busca texto literal (case-insensitive) en los ' +
			'cuerpos de todos los artículos capturados. Devuelve el primer fragmento de ' +
			'coincidencia por artículo. Envía entre 1 y 3 patrones, cada uno de 3+ ' +
			'caracteres. Prefiere patrones literales y específicos que aparezcan en el ' +
			'texto (nombres propios, términos técnicos, frases concretas) sobre palabras ' +
			'genéricas; genera tú los patrones a partir de la pregunta del usuario y de ' +
			'lo que ya hayas encontrado en iteraciones anteriores. Si ya buscaste algo, ' +
			'no repitas patrones idénticos: refínalos. Para exigir que un artículo contenga ' +
			'dos conceptos a la vez (por ejemplo una marca y un tema), envía ambos como ' +
			'patrones con require: "all": solo devolverá artículos que contengan TODOS los ' +
			'patrones. Para buscar una frase literal contigua, úsala como un único patrón.',
		parameters: {
			type: 'object',
			properties: {
				patterns: {
					type: 'array',
					items: { type: 'string' },
					minItems: 1,
					maxItems: SEARCH_MAX_PATTERNS,
					description: 'Términos literales de 3+ caracteres a buscar en los artículos.'
				},
				require: {
					type: 'string',
					enum: ['any', 'all'],
					description:
						"'any' (default) devuelve artículos que contienen al menos un patrón; " +
						"'all' solo los que contienen todos los patrones."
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
			'read_raw_content(url) devuelve el cuerpo completo guardado de un artículo ' +
			'capturado. Úsalo después de search_raw_content para leer un artículo ' +
			'prometedor. La URL debe ser una de las devueltas por la búsqueda.',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'URL exacta del artículo, tal como aparece en los resultados.'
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
			'extract_web_links(url) extrae los enlaces del MISMO DOMINIO de una página web en ' +
			'vivo (no de la biblioteca). Úsala para descubrir páginas relacionadas cuando el ' +
			'usuario pide más fuentes, cuando la biblioteca no cubre el tema o cuando da una ' +
			'URL y pregunta qué hay alrededor. Devuelve un listado de URLs con su descripción; ' +
			'NO lee el contenido de esas páginas: para leer una, llamá después a ' +
			'read_web_page(url). Solo devuelve enlaces http(s) del mismo host (www. cuenta ' +
			'como el mismo dominio).',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'URL http(s) de la página de la que extraer los enlaces.'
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
			'read_web_page(url) lee el contenido de una página web en vivo y lo devuelve como ' +
			'markdown, aunque no esté capturada en la biblioteca. Úsala después de ' +
			'extract_web_links para leer una página descubierta, o cuando el usuario da una ' +
			'URL que no está en la biblioteca. Para artículos ya capturados preferí ' +
			'read_raw_content: lee el cuerpo guardado sin volver a renderizar la página.',
		parameters: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					format: 'uri',
					description: 'URL http(s) de la página a leer.'
				}
			},
			required: ['url']
		}
	}
};

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createAgentTools(deps: AgentToolDeps): Record<string, AgentTool> {
	const searchRaw: AgentTool = {
		schema: searchToolSchema,
		summary: 'Busca texto literal en los cuerpos de los artículos capturados.',
		execute: async (args, context) => {
			const { patterns, notes } = normalizePatterns(args.patterns);
			if (patterns.length === 0) {
				return {
					ok: true,
					text: ['No hay patrones válidos.', ...notes, SEARCH_SCHEMA_HINT].join('\n')
				};
			}

			const requireMode = args.require ?? 'any';
			if (requireMode !== 'any' && requireMode !== 'all') {
				return {
					ok: true,
					text:
						`require debe ser "any" o "all" (recibido: ${String(args.require)}). ` +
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
					? `${capped ? `${shown.length} de ${articles.length}` : articles.length} ` +
						`artículos contienen todos los patrones (de ${rawTotal} coincidencias por patrón)` +
						`${capped ? ' (cap aplicado)' : ''}.`
					: `${capped ? `${shown.length} de ${rawTotal}` : rawTotal} coincidencias` +
						`${capped ? ' (cap aplicado)' : ''}. Artículos con coincidencia: ${articles.length}.`;
			const breakdown = counts.map((entry) => `"${entry.pattern}" → ${entry.count}`).join(' | ');
			const lines = shown.map((match) => {
				const snippets = snippetsByUrl.get(match.url) ?? [];
				const detail =
					requireMode === 'all'
						? snippets.map((snippet, i) => `  "${patterns[i]}": ${snippet}`).join('\n')
						: `  ${formatSnippet(match, knobs.snippetCapChars)}`;
				return (
					`- ${match.url || '(url desconocida)'} — ${match.article?.title || '(sin título)'}\n` +
					detail
				);
			});

			return {
				ok: true,
				text: [
					header,
					`Patrones: ${breakdown}`,
					...(notes.length ? [`Notas: ${notes.join('; ')}`] : []),
					'',
					...lines,
					'',
					'¿Busca de nuevo con patrones más específicos, o lee un artículo con read_raw_content(url)?'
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
		summary: 'Devuelve el cuerpo guardado de un artículo capturado.',
		execute: async (args, context) => {
			if (typeof args.url !== 'string' || !args.url.trim()) {
				return {
					ok: true,
					text: `Falta la URL del artículo. Envía {"url": "https://…"}.`
				};
			}
			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const body = await deps.readRawContent(args.url);
			if (body === null) {
				return { ok: true, text: `No hay cuerpo guardado para esa URL: ${args.url}` };
			}
			const article = await deps.readArticle(args.url);
			const header = `Fuente: ${args.url}${article?.title ? ` — ${article.title}` : ''}\n`;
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
					`\n[…truncado: ${total} chars; usa search_raw_content con patrones más específicos para acotar]`,
				sources: [source]
			};
		}
	};

	const extractPageLinks: AgentTool = {
		schema: linksToolSchema,
		summary: 'Extrae los enlaces del mismo dominio de una página web en vivo.',
		execute: async (args, context) => {
			const url = typeof args.url === 'string' ? args.url.trim() : '';
			if (!url) {
				return {
					ok: true,
					text: 'Falta la URL de la página. Envía {"url": "https://…"}.'
				};
			}

			let links: ExtractedLink[];
			try {
				links = await deps.extractLinks(url);
			} catch (error) {
				return {
					ok: true,
					text: `No se pudieron extraer enlaces de ${url}: ${errorText(error)}`
				};
			}

			if (links.length === 0) {
				return { ok: true, text: `No se encontraron enlaces del mismo dominio en ${url}.` };
			}

			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const shown = links.slice(0, knobs.linksResultCap);
			const capped = links.length > knobs.linksResultCap;
			const header =
				`${capped ? `${shown.length} de ${links.length}` : links.length} enlaces del ` +
				`mismo dominio${capped ? ' (cap aplicado)' : ''}.`;
			const lines = shown.map(
				(link) => `- ${link.url} — ${link.description || '(sin descripción)'}`
			);

			return {
				ok: true,
				text: [
					header,
					'',
					...lines,
					'',
					'Para leer una de estas páginas, usa read_web_page(url).'
				].join('\n')
			};
		}
	};

	const readWeb: AgentTool = {
		schema: readWebSchema,
		summary: 'Lee una página web en vivo como markdown.',
		execute: async (args, context) => {
			const url = typeof args.url === 'string' ? args.url.trim() : '';
			if (!url) {
				return {
					ok: true,
					text: 'Falta la URL de la página. Envía {"url": "https://…"}.'
				};
			}

			let article: ExtractedArticle;
			try {
				article = await deps.extractArticle(url);
			} catch (error) {
				return { ok: true, text: `No se pudo leer ${url}: ${errorText(error)}` };
			}

			const knobs = context?.knobs ?? AGENT_SEARCH_KNOB_DEFAULTS;
			const header = `Fuente: ${url}${article.title ? ` — ${article.title}` : ''}\n`;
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
					`\n[…truncado: ${total} chars; pedí una sección concreta si necesitás el resto]`,
				sources: [source]
			};
		}
	};

	return {
		[searchRaw.schema.function.name]: searchRaw,
		[readRaw.schema.function.name]: readRaw,
		[extractPageLinks.schema.function.name]: extractPageLinks,
		[readWeb.schema.function.name]: readWeb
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
	extractArticle
});
