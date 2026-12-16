import type { LlamaResponseFormat } from '@/lib/utils/inference/llama-completions';
import type { AnalysisEntity, EntityType } from '@/types/articleAnalysis.types';

export const ENTITY_TYPES = ['PER', 'ORG', 'LOC', 'MISC'] as const;

const ENTITY_TYPE_SET = new Set<string>(ENTITY_TYPES);

/** JSON schema for the article-level NER extraction call. */
export const WINDOW_ENTITIES_RESPONSE_FORMAT: LlamaResponseFormat = {
	type: 'json_schema',
	json_schema: {
		name: 'window_entities',
		strict: true,
		schema: {
			type: 'object',
			properties: {
				entities: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							name: { type: 'string' },
							type: { type: 'string', enum: [...ENTITY_TYPES] }
						},
						required: ['name', 'type'],
						additionalProperties: false
					}
				}
			},
			required: ['entities'],
			additionalProperties: false
		}
	}
};

function entityKey(name: string): string {
	return name.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();
}

/**
 * Validates and normalizes the entity list of a structured response.
 *
 * Throws on a malformed shape so the caller can report the extraction failure;
 * empty names are skipped and duplicates are deduped by normalized name.
 */
export function parseAnalysisEntities(value: unknown): AnalysisEntity[] {
	if (!Array.isArray(value)) {
		throw new Error('entities response must be an array');
	}

	const entities: AnalysisEntity[] = [];
	const seen = new Set<string>();

	for (const item of value) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			throw new Error('entity must be an object');
		}
		const record = item as Record<string, unknown>;
		if (typeof record.name !== 'string') {
			throw new Error('entity name must be a string');
		}
		if (typeof record.type !== 'string' || !ENTITY_TYPE_SET.has(record.type)) {
			throw new Error('entity type must be PER, ORG, LOC or MISC');
		}

		const name = record.name.replace(/\s+/g, ' ').trim();
		if (!name) continue;

		const key = entityKey(name);
		if (seen.has(key)) continue;
		seen.add(key);
		entities.push({ name, type: record.type as EntityType });
	}

	return entities;
}

/** Parses the assistant answer of the entity extraction call. */
export function parseEntitiesResponse(text: string): AnalysisEntity[] {
	const parsed = JSON.parse(text) as unknown;
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('entities response must be a JSON object');
	}
	return parseAnalysisEntities((parsed as Record<string, unknown>).entities);
}
