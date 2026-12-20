import { invoke } from '@tauri-apps/api/core';
import { createEmbeddings } from '@/lib/utils/inference/llama-completions';
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from '@/lib/utils/inference/constants';
import {
	EMPTY_SAMPLE_TEXT_ERROR,
	buildCategoryQueryViews,
	normalizeSampleText,
	rankExemplarMatches
} from '@/lib/utils/categoryText';
import { viewState } from '@/stores/viewStore.svelte';
import type { AnalysisEntity } from '@/types/articleAnalysis.types';

export {
	EMPTY_SAMPLE_TEXT_ERROR,
	normalizeSampleText,
	SAMPLE_TEXT_MAX_LENGTH
} from '@/lib/utils/categoryText';
export type { NormalizedSampleText } from '@/lib/utils/categoryText';

export class SemanticEmbeddingError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'SemanticEmbeddingError';
	}
}

export class SemanticStoreError extends Error {
	constructor(message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'SemanticStoreError';
	}
}

/** Which error-center feature owns a semantic store failure. */
export function semanticErrorFeature(error: unknown): 'inference' | 'db' {
	return error instanceof SemanticEmbeddingError ? 'inference' : 'db';
}

async function embedTexts(texts: string[], model: string = EMBEDDING_MODEL): Promise<number[][]> {
	if (texts.length === 0) return [];
	let response;
	try {
		response = await createEmbeddings({ model, input: texts });
	} catch (error) {
		throw new SemanticEmbeddingError('Embeddings service request failed', { cause: error });
	}

	const embeddings = [...response.data]
		.sort((a, b) => a.index - b.index)
		.map((entry) => entry.embedding);
	if (
		embeddings.length !== texts.length ||
		embeddings.some((embedding) => !Array.isArray(embedding) || embedding.length === 0)
	) {
		throw new SemanticEmbeddingError('Embeddings service returned no vector');
	}
	return embeddings;
}

async function invokeSemantic<T>(command: string, args?: Record<string, unknown>): Promise<T> {
	try {
		return await invoke<T>(command, args);
	} catch (error) {
		throw new SemanticStoreError(`Semantic store command "${command}" failed`, { cause: error });
	}
}

export interface CategorySampleRecord {
	id: number;
	categoryId: string;
	text: string;
	textNorm: string;
	modelName: string;
	dimensions: number;
	createdAt: number;
}

export interface ProfileSampleRecord {
	id: number;
	profileId: string;
	text: string;
	textNorm: string;
	modelName: string;
	dimensions: number;
	createdAt: number;
}

export interface SemanticSampleInput {
	text: string;
	textNorm: string;
	embedding: number[];
	modelName: string;
	dimensions: number;
}

export interface SemanticSimilarityResult {
	id: string;
	distance: number;
}

export interface SemanticModelCounts {
	total: number;
	matching: number;
}

export interface SemanticModelStatus {
	categories: SemanticModelCounts;
	profiles: SemanticModelCounts;
}

export async function listCategorySamples(categoryId: string): Promise<CategorySampleRecord[]> {
	return invokeSemantic<CategorySampleRecord[]>('list_category_embedding_samples', {
		categoryId
	});
}

export async function listProfileSamples(profileId: string): Promise<ProfileSampleRecord[]> {
	return invokeSemantic<ProfileSampleRecord[]>('list_profile_embedding_samples', { profileId });
}

async function listAllCategorySamples(): Promise<CategorySampleRecord[]> {
	return invokeSemantic<CategorySampleRecord[]>('list_all_category_embedding_samples');
}

async function listAllProfileSamples(): Promise<ProfileSampleRecord[]> {
	return invokeSemantic<ProfileSampleRecord[]>('list_all_profile_embedding_samples');
}

async function addSample(
	command: string,
	ownerArgs: Record<string, string>,
	rawText: string,
	model: string
): Promise<boolean> {
	const normalized = normalizeSampleText(rawText);
	if (!normalized.ok) {
		if (normalized.error === EMPTY_SAMPLE_TEXT_ERROR) return false;
		throw new SemanticEmbeddingError(normalized.error);
	}

	await ensureSemanticEmbeddingsFresh(model);
	const [embedding] = await embedTexts([normalized.text], model);
	return invokeSemantic<boolean>(command, {
		...ownerArgs,
		text: normalized.text,
		textNorm: normalized.textNorm,
		embedding,
		modelName: model,
		dimensions: embedding.length
	});
}

export async function addCategorySample(
	categoryId: string,
	text: string,
	model: string = EMBEDDING_MODEL
): Promise<boolean> {
	return addSample('add_category_embedding_sample', { categoryId }, text, model);
}

export async function addProfileSample(
	profileId: string,
	text: string,
	model: string = EMBEDDING_MODEL
): Promise<boolean> {
	return addSample('add_profile_embedding_sample', { profileId }, text, model);
}

export async function removeCategorySample(sampleId: number): Promise<boolean> {
	return invokeSemantic<boolean>('remove_category_embedding_sample', { id: sampleId });
}

export async function removeProfileSample(sampleId: number): Promise<boolean> {
	return invokeSemantic<boolean>('remove_profile_embedding_sample', { id: sampleId });
}

async function buildSampleInputs(texts: string[], model: string): Promise<SemanticSampleInput[]> {
	const normalizedByKey = new Map<string, { text: string; textNorm: string }>();
	for (const raw of texts) {
		const normalized = normalizeSampleText(raw);
		if (!normalized.ok) {
			if (normalized.error === EMPTY_SAMPLE_TEXT_ERROR) continue;
			throw new SemanticEmbeddingError(normalized.error);
		}
		if (!normalizedByKey.has(normalized.textNorm)) {
			normalizedByKey.set(normalized.textNorm, {
				text: normalized.text,
				textNorm: normalized.textNorm
			});
		}
	}

	const unique = [...normalizedByKey.values()];
	const embeddings = await embedTexts(
		unique.map((entry) => entry.text),
		model
	);
	return unique.map((entry, index) => ({
		text: entry.text,
		textNorm: entry.textNorm,
		embedding: embeddings[index],
		modelName: model,
		dimensions: embeddings[index].length
	}));
}

export async function recalculateCategoryEmbedding(
	categoryId: string,
	texts?: string[],
	model: string = EMBEDDING_MODEL
): Promise<void> {
	if (texts === undefined) {
		await invokeSemantic<void>('recalculate_category_embedding', { categoryId });
		return;
	}
	const samples = await buildSampleInputs(texts, model);
	await invokeSemantic<void>('recalculate_category_embedding', { categoryId, samples });
}

export async function recalculateProfileEmbedding(
	profileId: string,
	texts?: string[],
	model: string = EMBEDDING_MODEL
): Promise<void> {
	if (texts === undefined) {
		await invokeSemantic<void>('recalculate_profile_embedding', { profileId });
		return;
	}
	const samples = await buildSampleInputs(texts, model);
	await invokeSemantic<void>('recalculate_profile_embedding', { profileId, samples });
}

interface StoredSemanticSample {
	ownerId: string;
	text: string;
	textNorm: string;
}

async function rebuildSampleSet(
	samples: StoredSemanticSample[],
	recalculateCommand: string,
	ownerArg: string,
	model: string
): Promise<void> {
	if (samples.length === 0) return;

	const grouped = new Map<string, StoredSemanticSample[]>();
	for (const sample of samples) {
		const group = grouped.get(sample.ownerId);
		if (group) group.push(sample);
		else grouped.set(sample.ownerId, [sample]);
	}

	const embeddings = await embedTexts(
		samples.map((sample) => sample.text),
		model
	);
	const bySample = new Map<StoredSemanticSample, number[]>();
	samples.forEach((sample, index) => bySample.set(sample, embeddings[index]));

	for (const [ownerId, ownerSamples] of grouped) {
		const inputs: SemanticSampleInput[] = ownerSamples.map((sample) => {
			const embedding = bySample.get(sample);
			if (!embedding || embedding.length === 0) {
				throw new SemanticEmbeddingError('Embeddings service returned no vector');
			}
			return {
				text: sample.text,
				textNorm: sample.textNorm,
				embedding,
				modelName: model,
				dimensions: embedding.length
			};
		});
		await invokeSemantic<void>(recalculateCommand, { [ownerArg]: ownerId, samples: inputs });
	}
}

let validatedSemanticModelKey: string | null = null;

/**
 * Re-embeds every stored sample of both sets with `model` and recalculates
 * every centroid. Used by Settings and by the automatic freshness check.
 */
export async function rebuildSemanticEmbeddings(model: string = EMBEDDING_MODEL): Promise<void> {
	const [categories, profiles] = await Promise.all([
		listAllCategorySamples(),
		listAllProfileSamples()
	]);

	await rebuildSampleSet(
		categories.map((sample) => ({
			ownerId: sample.categoryId,
			text: sample.text,
			textNorm: sample.textNorm
		})),
		'recalculate_category_embedding',
		'categoryId',
		model
	);
	await rebuildSampleSet(
		profiles.map((sample) => ({
			ownerId: sample.profileId,
			text: sample.text,
			textNorm: sample.textNorm
		})),
		'recalculate_profile_embedding',
		'profileId',
		model
	);

	validatedSemanticModelKey = null;
}

/**
 * Rebuilds the stored samples when they were created with another embedding
 * model or dimension. Cached per model signature so classification does not
 * re-check on every run.
 */
export async function ensureSemanticEmbeddingsFresh(
	model: string = EMBEDDING_MODEL,
	dimensions: number = EMBEDDING_DIMENSIONS
): Promise<void> {
	const key = `${model}:${dimensions}`;
	if (validatedSemanticModelKey === key) return;

	const status = await invokeSemantic<SemanticModelStatus>('get_semantic_model_status', {
		modelName: model,
		dimensions
	});
	const categoriesStale =
		status.categories.total > 0 && status.categories.matching < status.categories.total;
	const profilesStale =
		status.profiles.total > 0 && status.profiles.matching < status.profiles.total;
	if (categoriesStale || profilesStale) {
		await rebuildSemanticEmbeddings(model);
	}

	validatedSemanticModelKey = key;
}

export async function searchSimilarCategories(
	text: string,
	limit = 5,
	model: string = EMBEDDING_MODEL
): Promise<SemanticSimilarityResult[]> {
	const query = text.trim();
	if (!query) return [];
	await ensureSemanticEmbeddingsFresh(model);
	const [embedding] = await embedTexts([query], model);
	const results = await invokeSemantic<Array<{ categoryId: string; distance: number }>>(
		'search_similar_categories',
		{ embeddings: [embedding], limit }
	);
	return results.map((result) => ({ id: result.categoryId, distance: result.distance }));
}

export async function searchSimilarProfiles(
	text: string,
	limit = 5,
	model: string = EMBEDDING_MODEL
): Promise<SemanticSimilarityResult[]> {
	const query = text.trim();
	if (!query) return [];
	await ensureSemanticEmbeddingsFresh(model);
	const [embedding] = await embedTexts([query], model);
	const results = await invokeSemantic<Array<{ profileId: string; distance: number }>>(
		'search_similar_profiles',
		{ embeddings: [embedding], limit }
	);
	return results.map((result) => ({ id: result.profileId, distance: result.distance }));
}

/**
 * Classifies an article by comparing a document view (`title + summary`) and
 * its unique entity names with the category centroids. No usable views → no
 * match. Ranking uses the stored classification knobs (`categoryTopN`,
 * `categoryMinSimilarity`, `categoryMargin`).
 */
export async function classifyByCategoryEmbeddings(params: {
	title?: string | null;
	summary?: string | null;
	entities: AnalysisEntity[];
}): Promise<string[]> {
	const views = buildCategoryQueryViews(params);
	if (views.length === 0) return [];

	await ensureSemanticEmbeddingsFresh();
	const embeddings = await embedTexts(views);
	const limit = Math.max(1, viewState.categories.length || 100);
	const results = await invokeSemantic<Array<{ categoryId: string; distance: number }>>(
		'search_similar_categories',
		{ embeddings, limit }
	);

	return rankExemplarMatches(
		results.map((result) => ({ categoryId: result.categoryId, distance: result.distance })),
		{
			topN: viewState.categoryTopN,
			minSimilarity: viewState.categoryMinSimilarity,
			margin: viewState.categoryMargin
		}
	);
}
