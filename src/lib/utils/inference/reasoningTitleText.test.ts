import { describe, expect, test } from 'bun:test';
import {
	buildReasoningTitleUserMessage,
	clipReasoning,
	composeReasoningTitle
} from './reasoningTitleText';

describe('clipReasoning', () => {
	test('keeps a short trace intact apart from outer whitespace', () => {
		expect(clipReasoning('  short trace  ')).toBe('short trace');
	});

	test('keeps the beginning and the end of a long trace', () => {
		const trace = `${'start '.repeat(260)}${'middle '.repeat(100)}${'finish '.repeat(100)}`;
		const clipped = clipReasoning(trace);

		expect(clipped.startsWith('start')).toBe(true);
		expect(clipped.endsWith('finish')).toBe(true);
		expect(clipped).toContain('…');
		expect(clipped.length).toBeLessThan(trace.length);
	});
});

describe('composeReasoningTitle', () => {
	test('prefixes the topic in the app language', () => {
		expect(composeReasoningTitle('la intención del usuario', 'es')).toBe(
			'Pensando la intención del usuario'
		);
		expect(composeReasoningTitle('how the API will be designed', 'en')).toBe(
			'Thinking about how the API will be designed'
		);
	});

	test('drops a prefix the model repeated, even inside wrappers', () => {
		expect(composeReasoningTitle('**"Pensando: la intención del usuario."**', 'es')).toBe(
			'Pensando la intención del usuario'
		);
		expect(composeReasoningTitle('Thinking about: the user intent', 'en')).toBe(
			'Thinking about the user intent'
		);
	});

	test('clamps a long topic to the word budget', () => {
		const title = composeReasoningTitle('one two three four five six seven eight nine ten', 'es');
		expect(title).toBe('Pensando one two three four five six seven eight');
	});

	test('returns empty when there is no usable topic', () => {
		expect(composeReasoningTitle('   ', 'es')).toBe('');
		expect(composeReasoningTitle('""', 'es')).toBe('');
	});
});

describe('buildReasoningTitleUserMessage', () => {
	test('includes the instruction, the question and the trace', () => {
		const message = buildReasoningTitleUserMessage('Name the topic.', 'Why?', 'a trace');
		expect(message).toContain('Name the topic.');
		expect(message).toContain('User question:\nWhy?');
		expect(message).toContain('Reasoning trace:\na trace');
	});

	test('bounds a very long question', () => {
		const message = buildReasoningTitleUserMessage('Name it.', 'q'.repeat(2000), 'a trace');
		expect(message).toContain(`User question:\n${'q'.repeat(600)}\n`);
		expect(message).not.toContain('q'.repeat(601));
	});
});
