import { describe, expect, test } from 'bun:test';
import { ReasoningSegmentCollector } from './reasoningSegments';

function makeCollector() {
	const host = { segments: [] as never[] };
	let counter = 0;
	const collector = new ReasoningSegmentCollector(host, () => `id-${++counter}`);
	return { host, collector };
}

describe('ReasoningSegmentCollector', () => {
	test('reuses the open segment of the same label', () => {
		const { collector } = makeCollector();
		const first = collector.open('iteration 1');
		collector.append(first, 'a');
		const second = collector.open('iteration 1');
		expect(second).toBe(first);
		collector.append(second, 'b');
		expect(first.text).toBe('ab');
	});

	test('opens a new segment when the label differs', () => {
		const { collector } = makeCollector();
		const first = collector.open('iteration 1');
		const second = collector.open('iteration 2');
		expect(second).not.toBe(first);
		expect(second.label).toBe('iteration 2');
	});

	test('does not reuse a closed segment', () => {
		const { collector } = makeCollector();
		const first = collector.open('brief — A');
		collector.close(first);
		const second = collector.open('brief — A');
		expect(second).not.toBe(first);
	});

	test('unlabeled segments reuse across calls', () => {
		const { collector } = makeCollector();
		const first = collector.open();
		expect(collector.open()).toBe(first);
	});

	test('append skips empty tokens', () => {
		const { collector } = makeCollector();
		const segment = collector.open();
		collector.append(segment, '');
		expect(segment.text).toBe('');
	});

	test('closeAll stops every stream and hasContent reflects text', () => {
		const { collector } = makeCollector();
		const a = collector.open('part 1/2');
		const b = collector.open('brief — A');
		collector.append(a, 'thinking');
		expect(collector.hasContent()).toBe(true);
		collector.closeAll();
		expect(a.streaming).toBe(false);
		expect(b.streaming).toBe(false);
	});

	test('hasContent is false before any token', () => {
		const { collector } = makeCollector();
		collector.open('iteration 1');
		expect(collector.hasContent()).toBe(false);
	});

	test('setTitle stores the heading on the segment', () => {
		const { collector } = makeCollector();
		const segment = collector.open();
		collector.setTitle(segment, 'Pensando la intención del usuario');
		expect(segment.title).toBe('Pensando la intención del usuario');
	});
});
