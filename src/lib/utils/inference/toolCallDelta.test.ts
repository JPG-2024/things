import { describe, expect, test } from 'bun:test';
import type { LlamaChatToolCall } from './llama-completions';
import { mergeToolCallDelta } from './toolCallDelta';

function emptyCall(): LlamaChatToolCall {
	return {
		id: null,
		type: 'function',
		index: 0,
		function: { name: '', arguments: '' }
	};
}

describe('mergeToolCallDelta', () => {
	test('keeps a name from the first chunk when later chunks omit it', () => {
		const withName = mergeToolCallDelta(emptyCall(), {
			index: 0,
			function: { name: 'search_raw_content', arguments: '{"pat' }
		});
		const merged = mergeToolCallDelta(withName, {
			index: 0,
			function: { name: '', arguments: 'terns":["AMD"]}' }
		});

		expect(merged.function.name).toBe('search_raw_content');
		expect(merged.function.arguments).toBe('{"patterns":["AMD"]}');
	});

	test('adopts a name that arrives in a later chunk', () => {
		const first = mergeToolCallDelta(emptyCall(), {
			index: 0,
			function: { name: '', arguments: '{"url":' }
		});
		const merged = mergeToolCallDelta(first, {
			index: 0,
			function: { name: 'read_raw_content', arguments: '"https://a"}' }
		});

		expect(merged.function.name).toBe('read_raw_content');
		expect(merged.function.arguments).toBe('{"url":"https://a"}');
	});

	test('a whitespace-only name does not erase the accumulated one', () => {
		const withName = mergeToolCallDelta(emptyCall(), {
			index: 0,
			function: { name: 'search_raw_content', arguments: '{}' }
		});
		const merged = mergeToolCallDelta(withName, {
			index: 0,
			function: { name: '  ', arguments: '' }
		});

		expect(merged.function.name).toBe('search_raw_content');
	});

	test('id, type and index fall back to the accumulated call', () => {
		const withId = mergeToolCallDelta(emptyCall(), {
			id: 'call-7',
			type: 'function',
			index: 2,
			function: { name: 'search_raw_content', arguments: '' }
		});
		const merged = mergeToolCallDelta(withId, {
			index: 2,
			function: { name: '', arguments: '{}' }
		});

		expect(merged.id).toBe('call-7');
		expect(merged.type).toBe('function');
		expect(merged.index).toBe(2);
	});
});
