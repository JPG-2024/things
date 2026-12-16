import { viewState } from '@/stores/viewStore.svelte';
import { mergeToolCallDelta } from './toolCallDelta';

export const DEFAULT_COMPLETION_OPTIONS = {
	model: 'llama-server',
	temperature: 0.8,
	min_p: 0.0,
	presence_penalty: 1.5,
	repetition_penalty: 1.0,
	stream: true
} as const;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];
export interface JsonObject {
	[key: string]: JsonValue;
}

export type LlamaResponseFormat =
	| { type: 'text' }
	// llama-server accepts a raw schema next to `type`, besides the OpenAI wrapper form.
	| { type: 'json_object'; schema?: JsonObject }
	| {
			type: 'json_schema';
			json_schema: {
				name: string;
				description?: string;
				schema?: JsonObject;
				strict?: boolean;
			};
	  };

export type LlamaToolChoice =
	| 'none'
	| 'auto'
	| 'required'
	// The name must match exactly one supplied tool; llama-server rejects any other.
	| {
			type: 'function';
			function: {
				name: string;
			};
	  }
	| {
			type: 'allowed_tools';
			allowed_tools: {
				mode: 'auto' | 'required';
				tools: LlamaTool[];
			};
	  };

export interface LlamaTool {
	type: 'function';
	defer_loading?: boolean;
	function: {
		name: string;
		description?: string;
		parameters?: JsonObject;
		// llama-server accepts this field but does not enforce it; providers do.
		strict?: boolean;
	};
}

export type LlamaChatMessageContentPart =
	| {
			type: 'text';
			text: string;
	  }
	| {
			type: 'image_url';
			image_url: {
				url: string;
				detail?: 'auto' | 'low' | 'high';
			};
	  }
	// Media parts are local files or URLs; `format` is ignored by the server.
	| {
			type: 'input_audio';
			input_audio: {
				data?: string;
				url?: string;
				format?: string;
			};
	  }
	| {
			type: 'input_video';
			input_video: {
				data?: string;
				url?: string;
			};
	  }
	| {
			type: 'video_url';
			video_url: {
				data?: string;
				url?: string;
			};
	  };

export interface LlamaChatToolCall {
	id?: string | null;
	type?: 'function';
	index?: number;
	function: {
		name: string;
		arguments: string;
	};
}

export interface LlamaStreamOptions {
	include_usage?: boolean;
	[key: string]: unknown;
}

export interface LlamaChatMessage {
	// `developer` is accepted by llama-server and mapped to system, except on gpt-oss.
	role: 'system' | 'user' | 'assistant' | 'tool' | 'developer';
	content?: string | LlamaChatMessageContentPart[] | null;
	name?: string;
	tool_call_id?: string;
	tool_calls?: LlamaChatToolCall[];
	function_call?: {
		name: string;
		arguments: string;
	};
	reasoning_content?: string; // <- add
}

export interface LlamaChatCompletionsRequest {
	model?: string; // Model identifier to run the completion with.
	messages: LlamaChatMessage[]; // Conversation history sent to the model.

	context?: string; // Local-only: prepended to the last user message and stripped before sending upstream.
	skipLanguageSuffix?: boolean; // Local-only: omits the "Respond in <app language>" suffix; stripped before sending upstream.

	// llama-server rejects tools combined with grammar, json_schema or response_format.
	tools?: LlamaTool[]; // Tool definitions the model may call.
	tool_choice?: LlamaToolChoice; // Strategy for whether the model should call tools.
	parallel_tool_calls?: boolean; // Allows multiple tool calls in the same turn.

	stream?: boolean; // Enables streaming partial tokens/events.
	stream_options?: LlamaStreamOptions; // Extra settings for streamed responses.

	response_format?: LlamaResponseFormat; // Constrains the shape of the model output.

	temperature?: number; // Controls randomness of token sampling.
	top_p?: number; // Uses nucleus sampling instead of full distribution.
	n?: number; // Number of completion choices to generate.
	stop?: string | string[]; // One or more sequences that stop generation.
	max_tokens?: number; // Legacy cap for generated tokens.
	max_completion_tokens?: number; // Maximum number of tokens the model may generate.
	presence_penalty?: number; // Penalizes introducing already-seen concepts less or more.
	frequency_penalty?: number; // Penalizes repeated token usage.
	logit_bias?: Record<string, number>; // Adjusts token selection probabilities.
	user?: string; // End-user identifier for tracing or abuse monitoring.
	seed?: number; // Seed for more repeatable sampling.

	// Thinking/reasoning control (translated per provider by chat-completions-provider).
	think?: boolean; // Canonical intent: false disables thinking/reasoning.
	enable_thinking?: boolean; // Legacy alias for `think`; also a no-op at the top level for llama-server.
	chat_template_kwargs?: Record<string, string | boolean | number>; // llama-server template kwargs, e.g. { enable_thinking: false }.
	reasoning_effort?: string; // llama-server/OpenRouter effort; 'none' disables thinking.
	reasoning?: {
		enabled?: boolean;
		effort?: string;
		exclude?: boolean;
	}; // OpenRouter unified reasoning control.
	reasoning_format?: string; // llama-server only: where thought tags are parsed (auto | none | deepseek).
	reasoning_control?: boolean; // llama-server only: arms early stop through /v1/chat/completions/control.

	// DashScope / compatible-mode options
	enable_search?: boolean; // Allows the model to use search when supported.

	// llama-server extensions frequently accepted by OAI route
	top_k?: number; // Limits sampling to the top-k most likely tokens.
	min_p?: number; // Filters out tokens below the minimum probability threshold.
	typical_p?: number; // Enables typical sampling based on token surprise.
	repeat_penalty?: number; // Penalizes recently repeated tokens.
	repeat_last_n?: number; // Number of recent tokens considered for repetition penalty.
	mirostat?: 0 | 1 | 2; // Selects the Mirostat sampling mode.
	mirostat_tau?: number; // Target entropy used by Mirostat.
	mirostat_eta?: number; // Learning rate used by Mirostat.
	grammar?: string; // Grammar constraint applied to generation.
	json_schema?: JsonObject; // JSON schema used to constrain structured output.
	cache_prompt?: boolean; // Reuses prompt cache when supported by the server.
	n_keep?: number; // Number of initial prompt tokens to always retain.
	n_predict?: number; // llama.cpp-style alias for generated token count.
	timings_per_token?: boolean; // Requests per-token timing metadata.
	return_tokens?: boolean; // Requests raw generated tokens in the response.
	return_progress?: boolean; // Requests intermediate progress events.
	response_fields?: string[]; // Selects optional extra fields to include in the response.

	[key: string]: unknown; // Allows provider-specific extra request fields.
}

export interface LlamaChatCompletionsUsage {
	prompt_tokens: number;
	completion_tokens: number;
	total_tokens: number;
	prompt_tokens_details?: {
		cached_tokens?: number;
	};
}

/** llama-server performance block (`timings_per_token` adds it to every chunk). */
export interface LlamaChatCompletionsTimings {
	cache_n: number;
	prompt_n: number;
	prompt_ms: number;
	prompt_per_token_ms: number;
	prompt_per_second: number;
	predicted_n: number;
	predicted_ms: number;
	predicted_per_token_ms: number;
	predicted_per_second: number;
	draft_n?: number;
	draft_n_accepted?: number;
}

export interface LlamaChatCompletionsChoice {
	index: number;
	message: LlamaChatMessage;
	finish_reason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null;
	logprobs?: unknown;
}

export interface LlamaChatCompletionsResponse {
	id: string;
	object: 'chat.completion';
	created: number;
	model: string;
	choices: LlamaChatCompletionsChoice[];
	usage?: LlamaChatCompletionsUsage;
	system_fingerprint?: string;
	timings?: LlamaChatCompletionsTimings;

	// llama-server can include additional fields (e.g. verbose output)
	[key: string]: unknown;
}

export interface LlamaEmbeddingsRequest {
	model: string;
	input: string | string[];
	encoding_format?: 'float' | 'base64';
	user?: string;
	dimensions?: number;
	[key: string]: unknown;
}

export interface LlamaEmbedding {
	object: 'embedding';
	embedding: number[];
	index: number;
}

export interface LlamaEmbeddingsUsage {
	prompt_tokens: number;
	total_tokens: number;
}

export interface LlamaEmbeddingsResponse {
	object: 'list';
	data: LlamaEmbedding[];
	model: string;
	usage?: LlamaEmbeddingsUsage;
	[key: string]: unknown;
}

export interface LlamaChatCompletionsDelta {
	role?: 'assistant';
	content?: string | null;
	reasoning_content?: string | null; // <- add
	tool_calls?: LlamaChatToolCall[];
	function_call?: {
		name?: string;
		arguments?: string;
	};
	[key: string]: unknown;
}

export interface LlamaChatCompletionsChunkChoice {
	index: number;
	delta: LlamaChatCompletionsDelta;
	finish_reason: 'stop' | 'length' | 'content_filter' | 'tool_calls' | null;
	logprobs?: unknown;
}

export interface LlamaChatCompletionsChunk {
	id: string;
	object: 'chat.completion.chunk';
	created: number;
	model: string;
	choices: LlamaChatCompletionsChunkChoice[];
	usage?: LlamaChatCompletionsUsage;
	timings?: LlamaChatCompletionsTimings;
	system_fingerprint?: string;
	[key: string]: unknown;
}

export interface LlamaChatCompletionOptions {
	headers?: HeadersInit;
	signal?: AbortSignal;
	onToken?: (tokenText: string, chunk: LlamaChatCompletionsChunk) => void;
	onChunk?: (chunk: LlamaChatCompletionsChunk) => void;
	onReasoningToken?: (tokenText: string, chunk: LlamaChatCompletionsChunk) => void; // <- add
}

export interface LlamaEmbeddingsOptions {
	headers?: HeadersInit;
	signal?: AbortSignal;
}

export class LlamaChatCompletionError extends Error {
	constructor(
		message: string,
		public status?: number,
		public payload?: unknown
	) {
		super(message);
		this.name = 'LlamaChatCompletionError';
	}
}

export class LlamaEmbeddingsError extends Error {
	constructor(
		message: string,
		public status?: number,
		public payload?: unknown
	) {
		super(message);
		this.name = 'LlamaEmbeddingsError';
	}
}

function isAbortError(error: unknown): boolean {
	return error instanceof DOMException
		? error.name === 'AbortError'
		: error instanceof Error && error.name === 'AbortError';
}

function joinUrl(baseUrl: string, path: string): string {
	return `${baseUrl.replace(/\/+$/, '')}${path.startsWith('/') ? '' : '/'}${path}`;
}

function extractSseDataLines(eventBlock: string): string[] {
	return eventBlock
		.split(/\r?\n/)
		.map((line) => line.trimEnd())
		.filter((line) => line.startsWith('data:'))
		.map((line) => line.slice('data:'.length).trimStart())
		.filter(Boolean);
}

function findSseSeparator(buffer: string): { index: number; length: number } | null {
	const index = buffer.search(/\r?\n\r?\n/);
	if (index === -1) return null;
	const match = buffer.slice(index).match(/^\r?\n\r?\n/);
	return { index, length: match?.[0].length ?? 2 };
}

async function parseSse(
	res: Response,
	onChunk: (chunk: LlamaChatCompletionsChunk) => void,
	signal?: AbortSignal
): Promise<void> {
	if (!res.body) return;

	const reader = res.body.getReader();
	const decoder = new TextDecoder('utf-8');
	let buffer = '';

	while (true) {
		if (signal?.aborted) {
			try {
				await reader.cancel();
			} catch {
				// ignore cancellation errors
			}
			return;
		}

		const { value, done } = await reader.read();
		if (done) break;

		buffer += decoder.decode(value, { stream: true });

		while (true) {
			const sep = findSseSeparator(buffer);
			if (!sep) break;

			const rawEvent = buffer.slice(0, sep.index);
			buffer = buffer.slice(sep.index + sep.length);

			for (const data of extractSseDataLines(rawEvent)) {
				if (data === '[DONE]') continue;
				onChunk(JSON.parse(data) as LlamaChatCompletionsChunk);
			}
		}
	}

	const trailing = buffer.trim();
	if (!trailing) return;

	for (const data of extractSseDataLines(trailing)) {
		if (data === '[DONE]') continue;
		onChunk(JSON.parse(data) as LlamaChatCompletionsChunk);
	}
}

function normalizeToolCalls(toolCalls: Record<number, LlamaChatToolCall>): LlamaChatToolCall[] {
	return Object.keys(toolCalls)
		.map((i) => Number(i))
		.sort((a, b) => a - b)
		.map((i) => toolCalls[i]);
}

interface ChoiceAccumulator {
	role?: 'assistant';
	content: string;
	reasoningContent: string; // <- add
	finish_reason: LlamaChatCompletionsChoice['finish_reason'];
	toolCalls: Record<number, LlamaChatToolCall>;
	functionCallName: string;
	functionCallArguments: string;
	logprobs?: unknown;
}

function toMessage(acc: ChoiceAccumulator): LlamaChatMessage {
	const toolCalls = normalizeToolCalls(acc.toolCalls);
	const hasFunctionCall = acc.functionCallName || acc.functionCallArguments;

	return {
		role: acc.role ?? 'assistant',
		content: acc.content || null,
		...(acc.reasoningContent ? { reasoning_content: acc.reasoningContent } : {}), // <- add
		...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
		...(hasFunctionCall
			? {
					function_call: {
						name: acc.functionCallName,
						arguments: acc.functionCallArguments
					}
				}
			: {})
	};
}

export async function chatCompletions(
	request: LlamaChatCompletionsRequest,
	options?: LlamaChatCompletionOptions
): Promise<LlamaChatCompletionsResponse> {
	const baseUrl = viewState.llamaBaseUrl;
	const url = joinUrl(baseUrl, '/v1/chat/completions');
	const streamEnabled =
		request.stream === true ||
		typeof options?.onToken === 'function' ||
		typeof options?.onReasoningToken === 'function'; // <- update
	const body: LlamaChatCompletionsRequest = {
		reasoning_effort: 'none',
		...request,
		// An attached onToken means the response is parsed as SSE, so the
		// request must stream even when the caller left `stream: false`.
		stream: streamEnabled
	};

	let res: Response;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(options?.headers ?? {})
			},
			body: JSON.stringify(body),
			signal: options?.signal
		});
	} catch (error) {
		if (isAbortError(error)) {
			throw error;
		}

		const detail =
			error instanceof Error && error.message.trim()
				? error.message.trim()
				: 'Unknown network error';

		throw new LlamaChatCompletionError(
			`llama-server is not running or not reachable at ${baseUrl}. Start it and retry. (${detail})`,
			undefined,
			error
		);
	}

	if (!res.ok) {
		const text = await res.text().catch(() => '');
		let payload: unknown;
		try {
			payload = text ? JSON.parse(text) : undefined;
		} catch {
			payload = text || undefined;
		}

		const message =
			typeof payload === 'object' && payload !== null && 'error' in payload
				? `${res.status} ${res.statusText} - ${JSON.stringify((payload as Record<string, unknown>).error)}`
				: `${res.status} ${res.statusText}${text ? ` - ${text}` : ''}`;

		throw new LlamaChatCompletionError(
			`llama-server /v1/chat/completions failed: ${message}`,
			res.status,
			payload
		);
	}

	if (!streamEnabled) {
		return (await res.json()) as LlamaChatCompletionsResponse;
	}

	const accumulators = new Map<number, ChoiceAccumulator>();
	let lastChunk: LlamaChatCompletionsChunk | null = null;
	let usage: LlamaChatCompletionsUsage | undefined;

	await parseSse(
		res,
		(chunk) => {
			lastChunk = chunk;
			if (chunk.usage) usage = chunk.usage;

			options?.onChunk?.(chunk);

			for (const choice of chunk.choices ?? []) {
				const index = choice.index ?? 0;
				const delta = choice.delta ?? {};

				const current =
					accumulators.get(index) ??
					({
						role: undefined,
						content: '',
						reasoningContent: '', // <- add
						finish_reason: null,
						toolCalls: {},
						functionCallName: '',
						functionCallArguments: ''
					} satisfies ChoiceAccumulator);

				if (delta.role) current.role = delta.role;

				const reasoningToken =
					typeof delta.reasoning_content === 'string' ? delta.reasoning_content : '';
				if (reasoningToken) {
					current.reasoningContent += reasoningToken;
					options?.onReasoningToken?.(reasoningToken, chunk);
				}

				const token = typeof delta.content === 'string' ? delta.content : '';
				if (token) {
					current.content += token;
					options?.onToken?.(token, chunk);
				}

				if (delta.function_call) {
					if (delta.function_call.name) current.functionCallName = delta.function_call.name;
					if (delta.function_call.arguments) {
						current.functionCallArguments += delta.function_call.arguments;
					}
				}

				if (delta.tool_calls?.length) {
					for (const deltaTc of delta.tool_calls) {
						const tcIndex = deltaTc.index ?? 0;
						const prev =
							current.toolCalls[tcIndex] ??
							({
								id: deltaTc.id ?? null,
								type: deltaTc.type ?? 'function',
								index: tcIndex,
								function: {
									name: deltaTc.function?.name ?? '',
									arguments: ''
								}
							} satisfies LlamaChatToolCall);

						current.toolCalls[tcIndex] = mergeToolCallDelta(prev, {
							...deltaTc,
							index: tcIndex,
							function: {
								name: deltaTc.function?.name ?? '',
								arguments: deltaTc.function?.arguments ?? ''
							}
						});
					}
				}

				if (choice.finish_reason !== null && choice.finish_reason !== undefined) {
					current.finish_reason = choice.finish_reason;
				}

				if (choice.logprobs !== undefined) current.logprobs = choice.logprobs;

				accumulators.set(index, current);
			}
		},
		options?.signal
	);

	const created =
		(lastChunk as LlamaChatCompletionsChunk | null)?.created ?? Math.floor(Date.now() / 1000);
	const model = (lastChunk as LlamaChatCompletionsChunk | null)?.model ?? request.model ?? '';
	const id = (lastChunk as LlamaChatCompletionsChunk | null)?.id ?? `chatcmpl-local-${created}`;

	const choices: LlamaChatCompletionsChoice[] = Array.from(accumulators.entries())
		.sort(([a], [b]) => a - b)
		.map(([index, acc]) => ({
			index,
			message: toMessage(acc),
			finish_reason: acc.finish_reason,
			...(acc.logprobs !== undefined ? { logprobs: acc.logprobs } : {})
		}));

	return {
		id,
		object: 'chat.completion',
		created,
		model,
		choices,
		...(usage ? { usage } : {})
	};
}

export async function createEmbeddings(
	request: LlamaEmbeddingsRequest,
	options?: LlamaEmbeddingsOptions
): Promise<LlamaEmbeddingsResponse> {
	const baseUrl = viewState.embeddingsBaseUrl;
	const url = joinUrl(baseUrl, '/v1/embeddings');

	let res: Response;
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(options?.headers ?? {})
			},
			body: JSON.stringify(request),
			signal: options?.signal
		});
	} catch (error) {
		if (isAbortError(error)) {
			throw error;
		}

		const detail =
			error instanceof Error && error.message.trim()
				? error.message.trim()
				: 'Unknown network error';

		throw new LlamaEmbeddingsError(
			`llama-server is not running or not reachable at ${baseUrl}. Start it and retry. (${detail})`,
			undefined,
			error
		);
	}

	if (!res.ok) {
		const text = await res.text().catch(() => '');
		let payload: unknown;
		try {
			payload = text ? JSON.parse(text) : undefined;
		} catch {
			payload = text || undefined;
		}

		const message =
			typeof payload === 'object' && payload !== null && 'error' in payload
				? `${res.status} ${res.statusText} - ${JSON.stringify((payload as Record<string, unknown>).error)}`
				: `${res.status} ${res.statusText}${text ? ` - ${text}` : ''}`;

		throw new LlamaEmbeddingsError(
			`llama-server /v1/embeddings failed: ${message}`,
			res.status,
			payload
		);
	}

	return (await res.json()) as LlamaEmbeddingsResponse;
}
