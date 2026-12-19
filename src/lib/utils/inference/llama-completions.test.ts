import { afterEach, describe, expect, mock, test } from 'bun:test';

mock.module('@/stores/viewStore.svelte', () => ({
	viewState: { llamaBaseUrl: 'http://llama.test' }
}));

const originalFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = originalFetch;
});

function sseStream(events: string[]): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	return new ReadableStream({
		start(controller) {
			for (const event of events) controller.enqueue(encoder.encode(event));
			controller.close();
		}
	});
}

describe('llamaChatCompletions', () => {
	test('streams when onToken is attached even if request.stream is false', async () => {
		const { chatCompletions } = await import('./llama-completions');
		const captured: { body: Record<string, unknown> | null } = { body: null };

		globalThis.fetch = (async (_input, init) => {
			captured.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
			return new Response(
				sseStream([
					'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"final "},"finish_reason":null}]}\n\n',
					'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"content":"summary"},"finish_reason":"stop"}]}\n\n',
					'data: [DONE]\n\n'
				]),
				{ status: 200, headers: { 'Content-Type': 'text/event-stream' } }
			);
		}) as typeof fetch;

		const tokens: string[] = [];
		const response = await chatCompletions(
			{
				model: 'm',
				stream: false,
				messages: [{ role: 'user', content: 'merge' }]
			},
			{ onToken: (token) => tokens.push(token) }
		);

		expect(captured.body?.stream).toBe(true);
		expect(tokens).toEqual(['final ', 'summary']);
		expect(response.choices[0]?.message.content).toBe('final summary');
	});
});
