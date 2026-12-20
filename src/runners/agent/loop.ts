/**
 * Agent loop: one completion → tool calls → tool results → completion, until
 * the model answers or the iteration cap is hit. Pure orchestration: no stores,
 * no UI, no error reporting. Errors from tools are infrastructure failures and
 * propagate; logical tool outcomes are returned as `ToolResult` so the model
 * can correct itself on the next iteration.
 */
import type {
	LlamaChatCompletionOptions,
	LlamaChatCompletionsRequest,
	LlamaChatCompletionsResponse,
	LlamaChatMessage
} from '@/lib/utils/inference/chat-completions-provider';
import type {
	JsonObject,
	JsonValue,
	LlamaChatToolCall
} from '@/lib/utils/inference/llama-completions';
import type { CurrentArticleListSnapshot } from '@/stores/currentArticleList';
import { isContextSizeError } from '@/runners/shared/contextSizeError';
import {
	AGENT_TOOLS,
	type AgentSearchKnobs,
	type AgentSource,
	type AgentTool,
	type ToolResult
} from './tools';

export type AgentCompleteFn = (
	request: LlamaChatCompletionsRequest,
	options?: LlamaChatCompletionOptions
) => Promise<LlamaChatCompletionsResponse>;

/** One accumulated article plus the short answer produced when it was read. */
export interface AgentArticle extends AgentSource {
	brief: string | null;
	reasoning?: string;
}

export interface AgentLoopOptions {
	messages: LlamaChatMessage[];
	complete?: AgentCompleteFn;
	tools?: Record<string, AgentTool>;
	systemPrompt?: string;
	maxIterations?: number;
	/** Minimum distinct, successfully executed tool calls before a final answer is accepted. */
	minToolCalls?: number;
	toolChoice?: 'auto' | 'required';
	/** Caps for the search/read tools; omitted values fall back to the module defaults. */
	searchKnobs?: AgentSearchKnobs;
	/** Snapshot of the article list the user was viewing when the turn started. */
	currentList?: CurrentArticleListSnapshot | null;
	/** Article characters sent to a per-article brief; the loop's tool result is unaffected. */
	briefBodyCapChars?: number;
	keepToolResults?: number;
	signal?: AbortSignal;
	/** Iteration completions only; conclusions use the dedicated callbacks below. */
	onToken?: (text: string, iteration: number) => void;
	onReasoningToken?: (text: string, iteration: number) => void;
	onToolCall?: (name: string, args: JsonObject, iteration: number) => void;
	onToolResult?: (name: string, text: string, iteration: number) => void;
	onSource?: (source: AgentSource, iteration: number) => void;
	onArticleBrief?: (article: AgentArticle, iteration: number) => void;
	onBriefReasoning?: (url: string, token: string) => void;
	/** Reasoning effort overrides; omitted values fall back to the chat setting. */
	iterationReasoningEffort?: string;
	briefReasoningEffort?: string;
	conclusionReasoningEffort?: string;
	/** Only the conclusion streams through these, so loop chatter stays in the loop. */
	onConclusionToken?: (text: string) => void;
	onConclusionReasoningToken?: (text: string) => void;
	onIteration?: (iteration: number) => void;
	/** Generate the final answer from the accumulated article sources. */
	conclude?: boolean;
}

export interface AgentLoopResult {
	finalText: string;
	messages: LlamaChatMessage[];
	sources: AgentSource[];
	articles: AgentArticle[];
	iterations: number;
	stopReason: 'stop' | 'max_iterations';
}

export const AGENT_DEFAULT_SYSTEM_PROMPT =
	'Eres un asistente que responde preguntas sobre la biblioteca de artículos del ' +
	'usuario y, cuando hace falta, sobre la web en vivo. Tienes herramientas para ' +
	'buscar y leer artículos capturados, extraer enlaces de una página y leer páginas ' +
	'web no capturadas: úsalas cuando la respuesta dependa de su contenido, antes de ' +
	'responder.';

export const AGENT_CONCLUSION_SYSTEM_PROMPT =
	'Eres un asistente que redacta una conclusión a partir de resultados recuperados ' +
	'de la biblioteca de artículos del usuario y de páginas web en vivo. Usa solo las ' +
	'fuentes listadas y cítalas como [1], [2]… en los párrafos donde las uses.';

export const AGENT_BRIEF_SYSTEM_PROMPT =
	'Eres un asistente que resume una única fuente de la biblioteca del usuario o de ' +
	'la web. En 2 a 4 frases, explica qué aporta a la pregunta; si no aporta nada, dilo ' +
	'brevemente. No cites otras fuentes ni inventes datos.';

function conclusionUserContent(question: string, articles: AgentArticle[]): string {
	const blocks = articles
		.map(
			(article, index) =>
				`[${index + 1}] ${article.url}${article.title ? ` — ${article.title}` : ''}\n` +
				(article.brief ?? article.snippet)
		)
		.join('\n\n');
	return (
		`Resultados recuperados (biblioteca y web):\n\n${blocks}\n\n` +
		`Pregunta: ${question}\n\n` +
		'Escribe la conclusión en párrafos cortos. Cada párrafo que se apoye en un ' +
		'resultado debe citar su fuente como [1], [2]…'
	);
}

const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_KEEP_TOOL_RESULTS = 6;
const DEFAULT_BRIEF_BODY_CHARS = 3000;

function effortField(
	effort: string | undefined
): Pick<LlamaChatCompletionsRequest, 'reasoning_effort'> {
	return effort ? { reasoning_effort: effort } : {};
}

function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * `chatCompletions` appends the language suffix to the last user message in
 * place, so every request needs fresh message objects. Older tool results are
 * blanked rather than removed: assistant(tool_calls) → tool must stay paired.
 */
function prepareMessages(history: LlamaChatMessage[], keepToolResults: number): LlamaChatMessage[] {
	const copies = history.map((message) => ({ ...message }));
	let seenToolResults = 0;
	for (let i = copies.length - 1; i >= 0; i--) {
		if (copies[i].role !== 'tool') continue;
		if (seenToolResults >= keepToolResults) {
			copies[i].content = '[resultado anterior omitido]';
		}
		seenToolResults++;
	}
	return copies;
}

/** Trims the body handed to a brief, preferring a paragraph boundary. */
function capBriefBody(body: string, maxChars: number): string {
	if (body.length <= maxChars) return body;
	const cut = body.slice(0, maxChars);
	const lastBreak = cut.lastIndexOf('\n\n');
	return lastBreak >= maxChars / 2 ? cut.slice(0, lastBreak) : cut;
}

/** Lazy import keeps this module testable without the inference stack. */
async function defaultComplete(
	request: LlamaChatCompletionsRequest,
	options?: LlamaChatCompletionOptions
): Promise<LlamaChatCompletionsResponse> {
	const { chatCompletions } = await import('@/lib/utils/inference/chat-completions-provider');
	const { viewState } = await import('@/stores/viewStore.svelte');
	const { sampling } = viewState.activeChatAgent;
	return chatCompletions(
		{
			model: 'llama-server',
			temperature: sampling.temperature,
			max_completion_tokens: sampling.maxTokens,
			top_p: sampling.topP,
			frequency_penalty: sampling.frequencyPenalty,
			presence_penalty: sampling.presencePenalty,
			reasoning_effort: viewState.chatReasoningEffort,
			...request
		},
		options
	);
}

function parseArguments(raw: string | undefined): JsonObject | null {
	try {
		const parsed: unknown = JSON.parse(raw || '{}');
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as JsonObject;
		}
		return null;
	} catch {
		return null;
	}
}

/** Order-independent serialization so reordered JSON keys count as one call. */
function stableValue(value: JsonValue): string {
	if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stableValue(value[key])}`)
			.join(',')}}`;
	}
	return JSON.stringify(value) ?? 'null';
}

export async function runAgentLoop(options: AgentLoopOptions): Promise<AgentLoopResult> {
	const complete = options.complete ?? defaultComplete;
	const tools = options.tools ?? AGENT_TOOLS;
	const maxIterations = options.maxIterations ?? DEFAULT_MAX_ITERATIONS;
	const minToolCalls = options.minToolCalls ?? 0;
	const keepToolResults = options.keepToolResults ?? DEFAULT_KEEP_TOOL_RESULTS;
	const briefBodyCapChars = options.briefBodyCapChars ?? DEFAULT_BRIEF_BODY_CHARS;
	const systemPrompt = options.systemPrompt ?? AGENT_DEFAULT_SYSTEM_PROMPT;
	const executedCallKeys = new Set<string>();
	const sources = new Map<string, AgentArticle>();
	const pendingBriefs: Promise<void>[] = [];

	/** Briefs stream into cards while the loop moves on; the conclusion waits for them. */
	async function settleBriefs(): Promise<void> {
		await Promise.allSettled(pendingBriefs);
		pendingBriefs.length = 0;
	}

	const question = [...options.messages].reverse().find((message) => message.role === 'user');
	const questionText = typeof question?.content === 'string' ? question.content : '';

	const history: LlamaChatMessage[] = [
		...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
		...options.messages
	];
	let lastContent = '';

	function collectSources(found: AgentSource[] | undefined, iteration: number): void {
		for (const source of found ?? []) {
			if (sources.has(source.url)) continue;
			const article: AgentArticle = { ...source, brief: null };
			sources.set(source.url, article);
			options.onSource?.(source, iteration);
		}
	}

	/** One short, article-scoped answer: the map step of the run. */
	function briefArticle(source: AgentSource, body: string, iteration: number): Promise<void> {
		const briefBody = capBriefBody(body, briefBodyCapChars);
		return (async () => {
			let reasoning = '';
			try {
				const response = await complete(
					{
						model: 'llama-server',
						messages: [
							{ role: 'system', content: AGENT_BRIEF_SYSTEM_PROMPT },
							{
								role: 'user',
								content:
									`Pregunta: ${questionText}\n\n` +
									`Artículo: ${source.title ?? source.url}\nURL: ${source.url}\n\n` +
									`Cuerpo:\n${briefBody}`
							}
						],
						stream: true,
						...effortField(options.briefReasoningEffort)
					},
					{
						signal: options.signal,
						onReasoningToken: (token) => {
							reasoning += token;
							options.onBriefReasoning?.(source.url, token);
						}
					}
				);
				const content = response.choices?.[0]?.message?.content;
				const brief = typeof content === 'string' && content.trim() ? content : null;
				const article = sources.get(source.url);
				if (article) {
					article.brief = brief;
					article.reasoning = reasoning || undefined;
					options.onArticleBrief?.({ ...article }, iteration);
				}
			} catch (error) {
				if (error instanceof DOMException && error.name === 'AbortError') throw error;
				// A brief never kills the run: the card falls back to its snippet.
			}
		})();
	}

	/** Sources are numbered here, so citations do not depend on the model's memory. */
	async function maybeConclude(): Promise<string> {
		await settleBriefs();
		if (!options.conclude || sources.size === 0) return lastContent;

		try {
			const response = await complete(
				{
					model: 'llama-server',
					messages: [
						{ role: 'system', content: AGENT_CONCLUSION_SYSTEM_PROMPT },
						{ role: 'user', content: conclusionUserContent(questionText, [...sources.values()]) }
					],
					stream: true,
					...effortField(options.conclusionReasoningEffort)
				},
				{
					signal: options.signal,
					onToken: (token) => options.onConclusionToken?.(token),
					onReasoningToken: (token) => options.onConclusionReasoningToken?.(token)
				}
			);
			const content = response.choices?.[0]?.message?.content;
			const text = typeof content === 'string' && content.trim() ? content : lastContent;
			history.push({ role: 'assistant', content: text });
			return text;
		} catch (error) {
			// A conclusion too big for the context degrades to the loop's own answer.
			if (isContextSizeError(error)) return lastContent;
			throw error;
		}
	}

	for (let iteration = 0; iteration < maxIterations; iteration++) {
		throwIfAborted(options.signal);
		options.onIteration?.(iteration);

		const response = await complete(
			{
				model: 'llama-server',
				messages: prepareMessages(history, keepToolResults),
				tools: Object.values(tools).map((tool) => tool.schema),
				tool_choice: options.toolChoice ?? 'auto',
				parallel_tool_calls: false,
				stream: true,
				...effortField(options.iterationReasoningEffort)
			},
			{
				signal: options.signal,
				onToken: (token) => options.onToken?.(token, iteration),
				onReasoningToken: (token) => options.onReasoningToken?.(token, iteration)
			}
		);

		const choice = response.choices?.[0];
		const toolCalls = choice?.message?.tool_calls;
		if (choice?.finish_reason === 'tool_calls' && toolCalls && toolCalls.length > 0) {
			const assistantCalls: LlamaChatToolCall[] = toolCalls.map((call, index) => ({
				...call,
				id: call.id ?? `call-${iteration}-${index}`
			}));
			history.push({
				role: 'assistant',
				content: choice.message.content ?? null,
				tool_calls: assistantCalls
			});

			for (const call of assistantCalls) {
				const name = call.function?.name ?? '';
				const parsedArgs = parseArguments(call.function?.arguments);
				const args = parsedArgs ?? {};
				const tool = tools[name];
				let result: ToolResult;
				if (!name.trim()) {
					result = {
						ok: true,
						text:
							'La llamada llegó sin function.name; reenvíala con el nombre de ' +
							`una herramienta disponible: ${Object.keys(tools).join(', ')}`
					};
				} else if (!tool) {
					result = {
						ok: true,
						text: `tool desconocida: ${name}; disponibles: ${Object.keys(tools).join(', ')}`
					};
				} else if (parsedArgs === null) {
					result = {
						ok: true,
						text:
							`Argumentos JSON inválidos para ${name}. Esperado: ` +
							JSON.stringify(tool.schema.function.parameters ?? {})
					};
				} else {
					result = await tool.execute(args, {
						knobs: options.searchKnobs,
						currentList: options.currentList
					});
					executedCallKeys.add(`${name}:${stableValue(args)}`);
					collectSources(result.sources, iteration);
				}

				options.onToolCall?.(name, args, iteration);
				options.onToolResult?.(name, result.text, iteration);
				history.push({ role: 'tool', tool_call_id: call.id ?? undefined, content: result.text });

				// A tool taking a URL and returning one source is a read: that is
				// the article the model chose to analyse, so it gets a brief.
				const readSource =
					result.sources?.length === 1 && typeof args.url === 'string'
						? result.sources[0]
						: undefined;
				if (readSource) pendingBriefs.push(briefArticle(readSource, result.text, iteration));
			}
			continue;
		}

		const message: LlamaChatMessage = choice?.message ?? { role: 'assistant', content: '' };
		const content = message.content;
		lastContent = typeof content === 'string' ? content : '';
		history.push(message);

		if (executedCallKeys.size < minToolCalls) {
			history.push({
				role: 'user',
				content:
					`Respuesta prematura: llevas ${executedCallKeys.size} de ${minToolCalls} ` +
					'llamadas mínimas a herramientas. Continúa buscando o leyendo con las ' +
					'herramientas antes de responder.'
			});
			continue;
		}

		return {
			finalText: await maybeConclude(),
			messages: history,
			sources: [...sources.values()],
			articles: [...sources.values()],
			iterations: iteration + 1,
			stopReason: 'stop'
		};
	}

	return {
		finalText: await maybeConclude(),
		messages: history,
		sources: [...sources.values()],
		articles: [...sources.values()],
		iterations: maxIterations,
		stopReason: 'max_iterations'
	};
}
