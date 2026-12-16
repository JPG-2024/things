import { describe, expect, test } from 'bun:test';
import { parseAnalysisEntities, parseEntitiesResponse } from './entities';

describe('parseEntitiesResponse', () => {
	test('parses, normalizes and deduplicates typed entities', () => {
		const entities = parseEntitiesResponse(
			JSON.stringify({
				entities: [
					{ name: '  Gaza  ', type: 'LOC' },
					{ name: 'gaza', type: 'LOC' },
					{ name: 'Naciones   Unidas', type: 'ORG' },
					{ name: '   ', type: 'MISC' }
				]
			})
		);

		expect(entities).toEqual([
			{ name: 'Gaza', type: 'LOC' },
			{ name: 'Naciones Unidas', type: 'ORG' }
		]);
	});

	test('rejects an unknown entity type', () => {
		expect(() =>
			parseEntitiesResponse(JSON.stringify({ entities: [{ name: 'Gaza', type: 'EVENT' }] }))
		).toThrow('entity type must be PER, ORG, LOC or MISC');
	});

	test('rejects invalid JSON', () => {
		expect(() => parseEntitiesResponse('{not json')).toThrow();
	});

	test('rejects a missing entity list', () => {
		expect(() => parseAnalysisEntities(undefined)).toThrow('entities response must be an array');
	});
});
