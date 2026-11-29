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
import { AGENT_TOOLS, type AgentTool, type ToolResult } from './tools';

export type AgentCompleteFn = (
	request: LlamaChatCompletionsRequest,
	options?: LlamaChatCompletionOptions
) => Promise<LlamaChatCompletionsResponse>;

export interface AgentLoopOptions {
	messages: LlamaChatMessage[];
	complete?: AgentCompleteFn;
	tools?: Record<string, AgentTool>;
	systemPrompt?: string;
	maxIterations?: number;
	/** Minimum distinct, successfully executed tool calls before a final answer is accepted. */
	minToolCalls?: number;
	toolChoice?: 'auto' | 'required';
	keepToolResults?: number;
	signal?: AbortSignal;
	onToken?: (text: string, iteration: number) => void;
	onReasoningToken?: (text: string, iteration: number) => void;
	onToolCall?: (name: string, args: JsonObject, iteration: number) => void;
	onToolResult?: (name: string, text: string, iteration: number) => void;
	onIteration?: (iteration: number) => void;
}

export interface AgentLoopResult {
	finalText: string;
	messages: LlamaChatMessage[];
	iterations: number;
	stopReason: 'stop' | 'max_iterations';
}

export const AGENT_DEFAULT_SYSTEM_PROMPT =
	'Eres un asistente que responde preguntas sobre la biblioteca de artículos del ' +
	'usuario. Tienes herramientas de búsqueda y lectura de artículos: úsalas cuando ' +
	'la respuesta dependa del contenido de los artículos, antes de responder.';

const DEFAULT_MAX_ITERATIONS = 8;
const DEFAULT_KEEP_TOOL_RESULTS = 6;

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

/** Lazy import keeps this module testable without the inference stack. */
async function defaultComplete(
	request: LlamaChatCompletionsRequest,
	options?: LlamaChatCompletionOptions
): Promise<LlamaChatCompletionsResponse> {
	const { chatCompletions } = await import('@/lib/utils/inference/chat-completions-provider');
	const { viewState } = await import('@/stores/viewStore.svelte');
	return chatCompletions(
		{
			model: 'llama-server',
			temperature: viewState.conversationTemperature,
			max_completion_tokens: viewState.conversationMaxTokens,
			top_p: viewState.conversationTopP,
			frequency_penalty: viewState.conversationFrequencyPenalty,
			presence_penalty: viewState.conversationPresencePenalty,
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
	const systemPrompt = options.systemPrompt ?? AGENT_DEFAULT_SYSTEM_PROMPT;
	const executedCallKeys = new Set<string>();

	const history: LlamaChatMessage[] = [
		...(systemPrompt ? [{ role: 'system' as const, content: systemPrompt }] : []),
		...options.messages
	];
	let lastContent = '';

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
				stream: true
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
					result = await tool.execute(args);
					executedCallKeys.add(`${name}:${stableValue(args)}`);
				}

				options.onToolCall?.(name, args, iteration);
				options.onToolResult?.(name, result.text, iteration);
				history.push({ role: 'tool', tool_call_id: call.id ?? undefined, content: result.text });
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
			finalText: lastContent,
			messages: history,
			iterations: iteration + 1,
			stopReason: 'stop'
		};
	}

	return {
		finalText: lastContent,
		messages: history,
		iterations: maxIterations,
		stopReason: 'max_iterations'
	};
}
