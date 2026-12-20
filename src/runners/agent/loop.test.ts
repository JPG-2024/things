import { describe, expect, test } from 'bun:test';
import type {
	JsonObject,
	LlamaChatCompletionsRequest,
	LlamaChatCompletionsResponse,
	LlamaChatMessage,
	LlamaChatToolCall
} from '@/lib/utils/inference/llama-completions';
import { runAgentLoop, type AgentCompleteFn } from './loop';
import type { AgentSource, AgentTool, AgentToolContext } from './tools';

function response(
	message: LlamaChatMessage,
	finishReason: LlamaChatCompletionsResponse['choices'][number]['finish_reason'] = 'stop'
): LlamaChatCompletionsResponse {
	return {
		id: 'response',
		object: 'chat.completion',
		created: 0,
		model: 'test',
		choices: [{ index: 0, message, finish_reason: finishReason }]
	};
}

function toolCall(name: string, args: JsonObject | string, id = 'call-1'): LlamaChatToolCall {
	return {
		id,
		type: 'function',
		function: {
			name,
			arguments: typeof args === 'string' ? args : JSON.stringify(args)
		}
	};
}

function asksForTool(call: LlamaChatToolCall): LlamaChatCompletionsResponse {
	return response({ role: 'assistant', content: null, tool_calls: [call] }, 'tool_calls');
}

function fakeTool(name: string, run: (args: JsonObject) => string | Promise<string>): AgentTool {
	return {
		schema: { type: 'function', function: { name, parameters: { type: 'object' } } },
		summary: name,
		execute: async (args) => ({ ok: true, text: await run(args) })
	};
}

function sourcedTool(name: string, sources: AgentSource[]): AgentTool {
	return {
		schema: { type: 'function', function: { name, parameters: { type: 'object' } } },
		summary: name,
		execute: async () => ({ ok: true, text: `used ${sources[0]?.url ?? 'none'}`, sources })
	};
}

function scripted(...responses: LlamaChatCompletionsResponse[]) {
	const requests: LlamaChatCompletionsRequest[] = [];
	let index = 0;
	const complete: AgentCompleteFn = async (request, options) => {
		requests.push(request);
		const chunk = {
			id: 'chunk',
			object: 'chat.completion.chunk' as const,
			created: 0,
			model: 'test',
			choices: []
		};
		options?.onToken?.('token', chunk);
		options?.onReasoningToken?.('thought', chunk);
		const next = responses[index++];
		if (!next) throw new Error('unexpected extra completion');
		return next;
	};
	return { complete, requests };
}

const echo = fakeTool('echo', (args) => `echoed ${String(args.value ?? '')}`);

describe('runAgentLoop', () => {
	test('runs a tool call and returns the next answer', async () => {
		const { complete, requests } = scripted(
			asksForTool(toolCall('echo', { value: 'x' })),
			response({ role: 'assistant', content: 'final answer' })
		);
		const toolCalls: Array<[string, JsonObject, number]> = [];
		const toolResults: Array<[string, string, number]> = [];
		const tokens: Array<[string, number]> = [];
		const reasoning: Array<[string, number]> = [];
		const iterations: number[] = [];

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			onToolCall: (name, args, i) => toolCalls.push([name, args, i]),
			onToolResult: (name, text, i) => toolResults.push([name, text, i]),
			onToken: (text, i) => tokens.push([text, i]),
			onReasoningToken: (text, i) => reasoning.push([text, i]),
			onIteration: (i) => iterations.push(i)
		});

		expect(result.finalText).toBe('final answer');
		expect(result.iterations).toBe(2);
		expect(result.stopReason).toBe('stop');
		expect(result.messages.map((m) => m.role)).toEqual([
			'system',
			'user',
			'assistant',
			'tool',
			'assistant'
		]);
		expect(toolCalls).toEqual([['echo', { value: 'x' }, 0]]);
		expect(toolResults).toEqual([['echo', 'echoed x', 0]]);
		expect(tokens).toEqual([
			['token', 0],
			['token', 1]
		]);
		expect(reasoning).toEqual([
			['thought', 0],
			['thought', 1]
		]);
		expect(iterations).toEqual([0, 1]);
		expect(requests[0].tools?.map((tool) => tool.function.name)).toEqual(['echo']);
		expect(requests[0].tool_choice).toBe('auto');
		expect(requests[0].parallel_tool_calls).toBe(false);
	});

	test('stops at maxIterations without treating it as an error', async () => {
		const call = asksForTool(toolCall('echo', {}));
		const { complete } = scripted(call, call, call);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			maxIterations: 3
		});

		expect(result.stopReason).toBe('max_iterations');
		expect(result.iterations).toBe(3);
		expect(result.finalText).toBe('');
	});

	test('a logical tool result keeps the loop going', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('echo', {})),
			response({ role: 'assistant', content: 'answered anyway' })
		);
		const tools = {
			broken: fakeTool('broken', () => 'invalid arguments, send {"value": 1}')
		};

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools,
			complete,
			onToolCall: () => {}
		});

		// Unknown tool names are logical results, so the second completion runs.
		expect(result.stopReason).toBe('stop');
		expect(result.messages[3]).toMatchObject({
			role: 'tool',
			content: expect.stringContaining('tool desconocida: echo')
		});
	});

	test('invalid JSON arguments are returned to the model as a logical result', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('echo', '{not json')),
			response({ role: 'assistant', content: 'fixed' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete
		});

		expect(result.finalText).toBe('fixed');
		expect(result.messages[3].content).toContain('Argumentos JSON inválidos para echo');
	});

	test('a tool call without a name is a logical result the model can retry', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('', { value: 'x' })),
			response({ role: 'assistant', content: 'retried' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete
		});

		expect(result.messages[3].content).toContain('sin function.name');
		expect(result.finalText).toBe('retried');
	});

	test('rejects premature answers until the minimum distinct tool calls are made', async () => {
		const { complete, requests } = scripted(
			response({ role: 'assistant', content: 'premature' }),
			asksForTool(toolCall('echo', { value: 'a' }, 'call-a')),
			response({ role: 'assistant', content: 'still premature' }),
			asksForTool(toolCall('echo', { value: 'b' }, 'call-b')),
			response({ role: 'assistant', content: 'final' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			minToolCalls: 2
		});

		expect(result.finalText).toBe('final');
		expect(result.stopReason).toBe('stop');
		expect(result.iterations).toBe(5);
		const nudges = result.messages.filter(
			(m) => m.role === 'user' && String(m.content).includes('Respuesta prematura')
		);
		expect(nudges.length).toBe(2);
		expect(String(nudges[0].content)).toContain('0 de 2');
		expect(String(nudges[1].content)).toContain('1 de 2');
		expect(String(requests[1].messages.at(-1)?.content)).toContain('0 de 2');
	});

	test('repeated calls (even with reordered keys) do not satisfy the minimum', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('echo', { a: 1, b: 2 }, 'call-1')),
			response({ role: 'assistant', content: 'premature' }),
			asksForTool(toolCall('echo', { b: 2, a: 1 }, 'call-2')),
			response({ role: 'assistant', content: 'last attempt' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			minToolCalls: 2,
			maxIterations: 4
		});

		expect(result.stopReason).toBe('max_iterations');
		expect(result.finalText).toBe('last attempt');
		expect(result.iterations).toBe(4);
	});

	test('logical tool failures do not count toward the minimum', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('unknown', {})),
			response({ role: 'assistant', content: 'premature' }),
			asksForTool(toolCall('echo', { value: 'ok' })),
			response({ role: 'assistant', content: 'final' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			minToolCalls: 1
		});

		expect(result.finalText).toBe('final');
		expect(result.stopReason).toBe('stop');
	});

	test('accumulates tool sources deduplicated by url', async () => {
		const first: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const second: AgentSource = { url: 'https://b', title: 'B', snippet: 'snippet b' };
		const tools = {
			search: sourcedTool('search', [first, second]),
			read: sourcedTool('read', [first])
		};
		const { complete } = scripted(
			asksForTool(toolCall('search', {})),
			asksForTool(toolCall('read', { url: 'https://a' })),
			response({ role: 'assistant', content: 'brief sobre A' }),
			response({ role: 'assistant', content: 'done' })
		);
		const seen: AgentSource[] = [];

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools,
			complete,
			onSource: (source) => seen.push(source)
		});

		expect(result.articles).toEqual([
			{ ...first, brief: 'brief sobre A', reasoning: 'thought' },
			{ ...second, brief: null }
		]);
		expect(seen).toEqual([first, second]);
	});

	test('generates a brief only for the article that was read', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const { complete, requests } = scripted(
			asksForTool(toolCall('read', { url: 'https://a' })),
			response({ role: 'assistant', content: 'brief sobre A' }),
			response({ role: 'assistant', content: 'loop answer' }),
			response({ role: 'assistant', content: 'conclusion [1]' })
		);
		const briefs: string[] = [];
		const conclusionTokens: string[] = [];

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read: sourcedTool('read', [source]) },
			complete,
			conclude: true,
			onArticleBrief: (article) => briefs.push(article.brief ?? ''),
			onConclusionToken: (token) => conclusionTokens.push(token)
		});

		expect(briefs).toEqual(['brief sobre A']);
		expect(result.articles[0].brief).toBe('brief sobre A');
		// The brief call asks about a single source and does not stream.
		expect(String(requests[1].messages[0].content)).toContain('única fuente');
		expect(String(requests[1].messages[1].content)).toContain('URL: https://a');
		expect(String(requests[3].messages[1].content)).toContain('brief sobre A');
		expect(conclusionTokens).toEqual(['token']);
		expect(result.finalText).toBe('conclusion [1]');
	});

	test('caps the body sent to a brief without touching the tool result', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const firstParagraph = 'a'.repeat(200);
		const secondParagraph = 'b'.repeat(200);
		const thirdParagraph = 'c'.repeat(200);
		const body = `${firstParagraph}\n\n${secondParagraph}\n\n${thirdParagraph}`;
		const read: AgentTool = {
			schema: { type: 'function', function: { name: 'read', parameters: { type: 'object' } } },
			summary: 'read',
			execute: async () => ({ ok: true, text: body, sources: [source] })
		};
		const { complete, requests } = scripted(
			asksForTool(toolCall('read', { url: 'https://a' })),
			response({ role: 'assistant', content: 'brief' }),
			response({ role: 'assistant', content: 'loop answer' }),
			response({ role: 'assistant', content: 'conclusion [1]' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read },
			complete,
			conclude: true,
			briefBodyCapChars: 450
		});

		const briefPrompt = String(requests[1].messages[1].content);
		expect(briefPrompt).toContain(firstParagraph);
		expect(briefPrompt).toContain(secondParagraph);
		expect(briefPrompt).not.toContain(thirdParagraph);
		// The loop's own tool result keeps the full body.
		expect(result.messages.find((message) => message.role === 'tool')?.content).toBe(body);
	});

	test('a brief does not block the next iteration but is settled before the conclusion', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		let calls = 0;
		let releaseBrief!: () => void;
		const briefGate = new Promise<void>((resolve) => (releaseBrief = resolve));
		const order: string[] = [];
		let conclusion = '';
		const complete: AgentCompleteFn = async (request) => {
			calls++;
			if (calls === 1) return asksForTool(toolCall('read', { url: 'https://a' }));
			if (calls === 2) {
				await briefGate;
				order.push('brief settled');
				return response({ role: 'assistant', content: 'brief listo' });
			}
			if (calls === 3) {
				order.push('iteration answer');
				releaseBrief();
				return response({ role: 'assistant', content: 'loop answer' });
			}
			conclusion = String(request.messages[1].content);
			return response({ role: 'assistant', content: 'conclusion [1]' });
		};
		const briefs: string[] = [];

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read: sourcedTool('read', [source]) },
			complete,
			conclude: true,
			onArticleBrief: (article) => briefs.push(article.brief ?? '')
		});

		expect(order).toEqual(['iteration answer', 'brief settled']);
		expect(briefs).toEqual(['brief listo']);
		expect(conclusion).toContain('brief listo');
		expect(result.finalText).toBe('conclusion [1]');
	});

	test('briefs are settled before a conclusion reached at maxIterations', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		let calls = 0;
		let releaseBrief!: () => void;
		const briefGate = new Promise<void>((resolve) => (releaseBrief = resolve));
		let conclusion = '';
		const complete: AgentCompleteFn = async (request) => {
			calls++;
			if (calls === 1) return asksForTool(toolCall('read', { url: 'https://a' }));
			if (calls === 2) {
				await briefGate;
				return response({ role: 'assistant', content: 'brief listo' });
			}
			if (calls === 3) {
				releaseBrief();
				return asksForTool(toolCall('search', {}));
			}
			conclusion = String(request.messages[1].content);
			return response({ role: 'assistant', content: 'conclusion [1]' });
		};

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: {
				read: sourcedTool('read', [source]),
				search: sourcedTool('search', [])
			},
			complete,
			conclude: true,
			maxIterations: 2
		});

		expect(result.stopReason).toBe('max_iterations');
		expect(conclusion).toContain('brief listo');
		expect(result.articles[0].brief).toBe('brief listo');
	});

	test('conclusion tokens do not reach the iteration callbacks', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const { complete } = scripted(
			asksForTool(toolCall('search', {})),
			response({ role: 'assistant', content: 'loop answer' }),
			response({ role: 'assistant', content: 'conclusion [1]' })
		);
		const iterationTokens: number[] = [];
		const conclusionTokens: string[] = [];

		await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { search: sourcedTool('search', [source]) },
			complete,
			conclude: true,
			onToken: (_text, iteration) => iterationTokens.push(iteration),
			onConclusionToken: (token) => conclusionTokens.push(token)
		});

		expect(iterationTokens).toEqual([0, 1]);
		expect(conclusionTokens).toEqual(['token']);
	});

	test('honors a different reasoning effort for iterations, briefs and the conclusion', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const { complete, requests } = scripted(
			asksForTool(toolCall('read', { url: 'https://a' })),
			response({ role: 'assistant', content: 'brief' }),
			response({ role: 'assistant', content: 'loop answer' }),
			response({ role: 'assistant', content: 'conclusion' })
		);

		await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read: sourcedTool('read', [source]) },
			complete,
			conclude: true,
			iterationReasoningEffort: 'low',
			briefReasoningEffort: 'medium',
			conclusionReasoningEffort: 'high'
		});

		expect(requests[0].reasoning_effort).toBe('low');
		expect(requests[1].reasoning_effort).toBe('medium');
		expect(requests[2].reasoning_effort).toBe('low');
		expect(requests[3].reasoning_effort).toBe('high');
	});

	test('streams brief reasoning and keeps it on the article', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		let calls = 0;
		const chunk = {
			id: 'chunk',
			object: 'chat.completion.chunk' as const,
			created: 0,
			model: 'test',
			choices: []
		};
		const complete: AgentCompleteFn = async (_request, options) => {
			calls++;
			if (calls === 1) return asksForTool(toolCall('read', { url: 'https://a' }));
			if (calls === 2) {
				options?.onReasoningToken?.('pensamiento', chunk);
				return response({ role: 'assistant', content: 'brief' });
			}
			return response({ role: 'assistant', content: 'done' });
		};
		const seen: Array<[string, string]> = [];

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read: sourcedTool('read', [source]) },
			complete,
			onBriefReasoning: (url, token) => seen.push([url, token])
		});

		expect(seen).toEqual([['https://a', 'pensamiento']]);
		expect(result.articles[0].reasoning).toBe('pensamiento');
	});

	test('search sources do not generate briefs', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		const { complete } = scripted(
			asksForTool(toolCall('search', { patterns: ['a'] })),
			response({ role: 'assistant', content: 'done' })
		);
		let briefCalls = 0;

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { search: sourcedTool('search', [source]) },
			complete,
			onArticleBrief: () => briefCalls++
		});

		expect(briefCalls).toBe(0);
		expect(result.articles[0].brief).toBeNull();
	});

	test('a context-size rejection of a brief falls back to its snippet', async () => {
		const source: AgentSource = { url: 'https://a', title: 'A', snippet: 'snippet a' };
		let calls = 0;
		const complete: AgentCompleteFn = async () => {
			calls++;
			if (calls === 1) return asksForTool(toolCall('read', { url: 'https://a' }));
			if (calls === 2) {
				throw new Error('exceed_context_size_error: prompt exceeds the available context size');
			}
			return response({ role: 'assistant', content: 'done' });
		};

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { read: sourcedTool('read', [source]) },
			complete
		});

		expect(result.articles[0].brief).toBeNull();
		expect(result.stopReason).toBe('stop');
	});

	test('concludes from the numbered sources and streams that conclusion', async () => {
		const source: AgentSource = { url: 'https://a', title: 'Article A', snippet: 'snippet a' };
		const { complete, requests } = scripted(
			asksForTool(toolCall('search', {})),
			response({ role: 'assistant', content: 'loop answer' }),
			response({ role: 'assistant', content: 'conclusion [1]' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { search: sourcedTool('search', [source]) },
			complete,
			conclude: true
		});

		expect(result.finalText).toBe('conclusion [1]');
		expect(result.articles).toEqual([{ ...source, brief: null }]);
		const conclusion = requests[2];
		expect(String(conclusion.messages[0].content)).toContain('conclusión');
		expect(String(conclusion.messages[1].content)).toContain('[1] https://a — Article A');
		expect(String(conclusion.messages[1].content)).toContain('snippet a');
		expect(String(conclusion.messages[1].content)).toContain('Pregunta: question?');
		expect(result.messages.at(-1)).toEqual({ role: 'assistant', content: 'conclusion [1]' });
	});

	test('a context-size rejection of the conclusion falls back to the loop answer', async () => {
		const source: AgentSource = { url: 'https://a', title: 'Article A', snippet: 'snippet a' };
		let calls = 0;
		const complete: AgentCompleteFn = async () => {
			calls++;
			if (calls === 1) return asksForTool(toolCall('search', {}));
			if (calls === 2) return response({ role: 'assistant', content: 'loop answer' });
			throw new Error('exceed_context_size_error: prompt exceeds the available context size');
		};

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { search: sourcedTool('search', [source]) },
			complete,
			conclude: true
		});

		expect(result.finalText).toBe('loop answer');
		expect(result.stopReason).toBe('stop');
	});

	test('a throwing tool aborts the run', async () => {
		const { complete } = scripted(
			asksForTool(toolCall('echo', {})),
			response({ role: 'assistant', content: 'never' })
		);

		await expect(
			runAgentLoop({
				messages: [{ role: 'user', content: 'question?' }],
				tools: {
					echo: fakeTool('echo', () => {
						throw new Error('invoke failed');
					})
				},
				complete
			})
		).rejects.toThrow('invoke failed');
	});

	test('an abort between iterations propagates as AbortError', async () => {
		const controller = new AbortController();
		const { complete } = scripted(
			asksForTool(toolCall('echo', {})),
			response({ role: 'assistant', content: 'never' })
		);
		let error: unknown;

		try {
			await runAgentLoop({
				messages: [{ role: 'user', content: 'question?' }],
				tools: { echo },
				complete,
				signal: controller.signal,
				onToolResult: () => controller.abort()
			});
		} catch (caught) {
			error = caught;
		}

		expect(error).toBeInstanceOf(DOMException);
		expect((error as DOMException).name).toBe('AbortError');
	});

	test('forwards the captured current article list to tool execution', async () => {
		let seenContext: AgentToolContext | undefined;
		const inspect: AgentTool = {
			schema: { type: 'function', function: { name: 'inspect', parameters: { type: 'object' } } },
			summary: 'inspect',
			execute: async (_args, context) => {
				seenContext = context;
				return { ok: true, text: 'inspected' };
			}
		};
		const currentList = {
			label: 'music',
			hasMore: false,
			items: [{ url: 'https://example.com/a', title: 'Track A' }]
		};
		const { complete } = scripted(
			asksForTool(toolCall('inspect', {})),
			response({ role: 'assistant', content: 'done' })
		);

		await runAgentLoop({
			messages: [{ role: 'user', content: 'download these' }],
			tools: { inspect },
			complete,
			currentList
		});

		expect(seenContext?.currentList).toEqual(currentList);
	});

	test('a context-size error from the provider propagates', async () => {
		const complete: AgentCompleteFn = async () => {
			throw new Error('exceed_context_size_error: prompt exceeds the available context size');
		};

		await expect(
			runAgentLoop({ messages: [{ role: 'user', content: 'question?' }], complete })
		).rejects.toThrow('exceed_context_size_error');
	});

	test('older tool results are pruned without breaking assistant/tool pairing', async () => {
		const calls = Array.from({ length: 4 }, (_, i) =>
			asksForTool(toolCall('echo', { value: i }, `call-${i}`))
		);
		const { complete, requests } = scripted(
			...calls,
			response({ role: 'assistant', content: 'done' })
		);

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete,
			keepToolResults: 2
		});

		const finalMessages = requests[requests.length - 1].messages;
		const toolContents = finalMessages.filter((m) => m.role === 'tool').map((m) => m.content);
		expect(toolContents).toEqual([
			'[resultado anterior omitido]',
			'[resultado anterior omitido]',
			'echoed 2',
			'echoed 3'
		]);
		expect(result.messages.map((m) => m.role)).toEqual([
			'system',
			'user',
			'assistant',
			'tool',
			'assistant',
			'tool',
			'assistant',
			'tool',
			'assistant',
			'tool',
			'assistant'
		]);
	});

	test('the provider never mutates the kept history', async () => {
		const { complete, requests } = (() => {
			const seen: LlamaChatCompletionsRequest[] = [];
			const complete: AgentCompleteFn = async (request) => {
				seen.push(request);
				for (const message of request.messages) {
					if (message.role === 'user' && typeof message.content === 'string') {
						message.content += '|';
					}
				}
				return seen.length === 1
					? asksForTool(toolCall('echo', {}))
					: response({ role: 'assistant', content: 'done' });
			};
			return { complete, requests: seen };
		})();

		const result = await runAgentLoop({
			messages: [{ role: 'user', content: 'question?' }],
			tools: { echo },
			complete
		});

		const lastUser = (messages: LlamaChatMessage[]) =>
			messages.filter((m) => m.role === 'user').at(-1)?.content;
		expect(lastUser(requests[0].messages)).toBe('question?|');
		expect(lastUser(requests[1].messages)).toBe('question?|');
		expect(lastUser(result.messages)).toBe('question?');
	});
});
