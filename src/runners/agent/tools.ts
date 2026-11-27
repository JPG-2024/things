/**
 * Agent tools. The schemas double as instructions: the model writes the search
 * keywords itself, so `search_raw_content`'s description is where the querying
 * policy lives. `createAgentTools` takes injected deps so the logic is testable
 * without Tauri; `AGENT_TOOLS` is the instance the loop uses in the app.
 */
import type { JsonObject, LlamaTool } from '@/lib/utils/inference/llama-completions';
import type { RawContentMatch } from '@/lib/utils/rawContent';
import { readRawContent, searchRawContent } from '@/lib/utils/rawContent';

export interface ToolResult {
	ok: true;
	text: string;
}

export interface AgentTool {
	schema: LlamaTool;
	execute(args: JsonObject): Promise<ToolResult>;
}

export interface AgentToolDeps {
	searchRawContent(pattern: string, contextChars: number): Promise<RawContentMatch[]>;
	readRawContent(url: string): Promise<string | null>;
}

const SEARCH_CONTEXT_CHARS = 60;
const MIN_PATTERN_LENGTH = 3;
const SEARCH_MAX_PATTERNS = 5;
const SEARCH_RESULT_CAP = 15;
const SNIPPET_CAP_CHARS = 300;
const READ_BODY_CAP_CHARS = 12_000;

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
function formatSnippet(match: RawContentMatch): string {
	const matchText = match.matchText ?? '';
	const budget = Math.max(0, SNIPPET_CAP_CHARS - countChars(matchText));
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
	'Envía {"patterns": ["término de 3+ caracteres", ...]} con entre 1 y 5 patrones.';

const searchToolSchema: LlamaTool = {
	type: 'function',
	function: {
		name: 'search_raw_content',
		description:
			'search_raw_content(patterns) busca texto literal (case-insensitive) en los ' +
			'cuerpos de todos los artículos capturados. Devuelve el primer fragmento de ' +
			'coincidencia por artículo. Envía entre 1 y 5 patrones, cada uno de 3+ ' +
			'caracteres. Prefiere patrones literales y específicos que aparezcan en el ' +
			'texto (nombres propios, términos técnicos, frases concretas) sobre palabras ' +
			'genéricas; genera tú los patrones a partir de la pregunta del usuario y de ' +
			'lo que ya hayas encontrado en iteraciones anteriores. Si ya buscaste algo, ' +
			'no repitas patrones idénticos: refínalos.',
		parameters: {
			type: 'object',
			properties: {
				patterns: {
					type: 'array',
					items: { type: 'string' },
					minItems: 1,
					maxItems: SEARCH_MAX_PATTERNS,
					description: 'Términos literales de 3+ caracteres a buscar en los artículos.'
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

export function createAgentTools(deps: AgentToolDeps): Record<string, AgentTool> {
	const searchRaw: AgentTool = {
		schema: searchToolSchema,
		execute: async (args) => {
			const { patterns, notes } = normalizePatterns(args.patterns);
			if (patterns.length === 0) {
				return {
					ok: true,
					text: ['No hay patrones válidos.', ...notes, SEARCH_SCHEMA_HINT].join('\n')
				};
			}

			const counts: Array<{ pattern: string; count: number }> = [];
			const byUrl = new Map<string, RawContentMatch>();
			for (const pattern of patterns) {
				const matches = await deps.searchRawContent(pattern, SEARCH_CONTEXT_CHARS);
				counts.push({ pattern, count: matches.length });
				for (const match of matches) {
					if (!byUrl.has(match.url)) byUrl.set(match.url, match);
				}
			}

			const articles = [...byUrl.values()].sort(
				(a, b) => (b.article?.createdAt ?? 0) - (a.article?.createdAt ?? 0)
			);
			const rawTotal = counts.reduce((sum, entry) => sum + entry.count, 0);
			const shown = articles.slice(0, SEARCH_RESULT_CAP);
			const capped = articles.length > SEARCH_RESULT_CAP;
			const header =
				`${capped ? `${shown.length} de ${rawTotal}` : rawTotal} coincidencias` +
				`${capped ? ' (cap aplicado)' : ''}. Artículos con coincidencia: ${articles.length}.`;
			const breakdown = counts.map((entry) => `"${entry.pattern}" → ${entry.count}`).join(' | ');
			const lines = shown.map(
				(match) =>
					`- ${match.url || '(url desconocida)'} — ${match.article?.title || '(sin título)'}\n` +
					`  ${formatSnippet(match)}`
			);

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
				].join('\n')
			};
		}
	};

	const readRaw: AgentTool = {
		schema: readToolSchema,
		execute: async (args) => {
			if (typeof args.url !== 'string' || !args.url.trim()) {
				return {
					ok: true,
					text: `Falta la URL del artículo. Envía {"url": "https://…"}.`
				};
			}
			const body = await deps.readRawContent(args.url);
			if (body === null) {
				return { ok: true, text: `No hay cuerpo guardado para esa URL: ${args.url}` };
			}
			const total = countChars(body);
			if (total <= READ_BODY_CAP_CHARS) return { ok: true, text: body };
			return {
				ok: true,
				text:
					firstChars(body, READ_BODY_CAP_CHARS) +
					`\n[…truncado: ${total} chars; usa search_raw_content con patrones más específicos para acotar]`
			};
		}
	};

	return {
		[searchRaw.schema.function.name]: searchRaw,
		[readRaw.schema.function.name]: readRaw
	};
}

export const AGENT_TOOLS: Record<string, AgentTool> = createAgentTools({
	searchRawContent: (pattern: string, contextChars: number) =>
		searchRawContent(pattern, { contextChars }),
	readRawContent
});
