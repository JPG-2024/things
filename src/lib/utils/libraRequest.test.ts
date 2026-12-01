import { expect, test } from 'bun:test';
import { buildLibraBody, extractStringList } from '@/lib/utils/libraRequest';

test('reads the list from the wrapped catalog payload', () => {
	expect(extractStringList({ voices: ['nina', 'omar'] }, 'voices')).toEqual(['nina', 'omar']);
	expect(extractStringList({ styles: ['calm'], languages: ['es'] }, 'languages')).toEqual(['es']);
});

test('tolerates a plain array and rejects unknown shapes', () => {
	expect(extractStringList(['nina'], 'voices')).toEqual(['nina']);
	expect(extractStringList({ profiles: [{ id: 'x' }] }, 'voices')).toEqual([]);
	expect(extractStringList({ voices: 'nina' }, 'voices')).toEqual([]);
	expect(extractStringList(null, 'voices')).toEqual([]);
});

test('drops non-string entries from the list', () => {
	expect(extractStringList({ voices: ['nina', 42, null, 'omar'] }, 'voices')).toEqual([
		'nina',
		'omar'
	]);
});

test('always sends text, voice and lang', () => {
	expect(buildLibraBody({ text: 'Hola', voice: 'nina', lang: 'es' })).toEqual({
		text: 'Hola',
		voice: 'nina',
		lang: 'es'
	});
});

test('omits empty style/pace and a zero seed', () => {
	const body = buildLibraBody({
		text: 'Hola',
		voice: 'nina',
		lang: 'es',
		style: '',
		pace: '',
		seed: 0
	});
	expect(body).not.toHaveProperty('style');
	expect(body).not.toHaveProperty('pace');
	expect(body).not.toHaveProperty('seed');
});

test('sends style, pace, seed, temperature and gap when set', () => {
	expect(
		buildLibraBody({
			text: 'Hola',
			voice: 'omar',
			lang: 'es',
			style: 'calm',
			pace: 'slow',
			seed: 42,
			temperature: 0.8,
			gap: 0.3
		})
	).toEqual({
		text: 'Hola',
		voice: 'omar',
		lang: 'es',
		style: 'calm',
		pace: 'slow',
		seed: 42,
		temperature: 0.8,
		gap: 0.3
	});
});
