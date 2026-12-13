/**
 * The last two steps of the pipeline: the title and the category.
 *
 * They used to be tasks; now they are plain functions called by the runner.
 */
import { chatCompletions } from '@/lib/utils/inference/chat-completions-provider';
import { assistantAnswerText } from '@/lib/utils/inference/assistant-text';
import { parseTitleText } from '@/lib/utils/inference/finalResponse';
import {
	ARTICLE_TITLE_MAX_WORDS,
	TITLE_SYSTEM_MESSAGE,
	buildTitleUserMessage
} from '@/lib/utils/inference/prompts';
import { DEFAULT_TITLE_COMPLETION_OPTIONS } from '@/lib/utils/inference/constants';
import { classifyByEmbedding } from '@/lib/utils/categoryEmbeddings';
import { errorStore, describeErrorChain } from '@/stores/errorStore.svelte';
import {
	assignCategoriesToArticle,
	assignCategoriesToProfile,
	getArticleCategories,
	getProfileCategories
} from '@/stores/webStore';
import { viewState } from '@/stores/viewStore.svelte';
import type { ArticleWindow } from '@/types/articleAnalysis.types';

/**
 * Generates the title of an article from its summary.
 *
 * Returns `null` when the model produces nothing usable, so the caller can
 * keep the title it already had.
 */
export async function buildArticleTitle(
	summary: string,
	options: { model?: string } = {}
): Promise<string | null> {
	const trimmed = summary.trim();
	if (!trimmed) return null;

	try {
		const response = await chatCompletions({
			...DEFAULT_TITLE_COMPLETION_OPTIONS,
			model: options.model ?? viewState.aiModel,
			stream: false,
			// The summary travels out of the prompt: `chatCompletions` prepends
			// it to the user message and strips it before reaching the server.
			context: trimmed,
			messages: [
				{ role: 'system', content: TITLE_SYSTEM_MESSAGE },
				{ role: 'user', content: buildTitleUserMessage() }
			]
		});

		// Reasoner models answer with their thinking trace before the title;
		// keep only the final response so the header never shows the trace.
		const title = parseTitleText(assistantAnswerText(response), ARTICLE_TITLE_MAX_WORDS);
		return title.trim() || null;
	} catch (error) {
		// Benign degradation: the card keeps the title it already had. Warn
		// level, but reported so it is not console-only.
		errorStore.report(error, {
			feature: 'inference',
			userMessage: 'Title generation failed — keeping the previous title',
			level: 'warn'
		});
		return null;
	}
}

/**
 * Classifies an article into category ids by comparing it with the category
 * exemplars.
 *
 * The comparison text is `title + summary`, the same representation the
 * exemplars were fed with.
 *
 * Throws when the embedding classifier fails, so the caller can decide whether
 * to keep going with the profile categories only. The wrapper message carries
 * the cause's own message so the console line is readable without expanding
 * the `cause` chain in the devtools.
 */
export async function classifyArticleCategory(params: {
	title: string | null;
	summary: string;
	windows: ArticleWindow[];
}): Promise<string[]> {
	try {
		return await classifyByEmbedding(params.windows, {
			title: params.title,
			summary: params.summary,
			topN: viewState.categoryTopN,
			minSimilarity: viewState.categoryMinSimilarity,
			margin: viewState.categoryMargin
		});
	} catch (error) {
		const reason = describeErrorChain(error);
		throw new Error(
			reason ? `Category classification failed: ${reason}` : 'Category classification failed',
			{ cause: error }
		);
	}
}

function dedupeIds(ids: string[]): string[] {
	return ids.filter((id, i, arr) => arr.indexOf(id) === i);
}

async function readProfileCategories(profileId?: string | null): Promise<string[]> {
	if (!profileId) return [];
	try {
		return await getProfileCategories(profileId);
	} catch (error) {
		const reason = describeErrorChain(error);
		throw new Error(
			reason
				? `Failed to read categories of profile "${profileId}": ${reason}`
				: `Failed to read categories of profile "${profileId}"`,
			{ cause: error }
		);
	}
}

/** Result of resolving the categories of an article. */
export interface ArticleCategoryResolution {
	/** Union of the profile and classifier ids, deduplicated (profile first). */
	categoryIds: string[];
	/** Ids contributed by the profile (channel or domain). */
	profileIds: string[];
	/** Ids contributed by the embedding classifier. */
	classifiedIds: string[];
}

/**
 * Resolves the categories of an article: the categories selected in the
 * filters panel first, then the categories linked to its profile (channel or
 * domain), then the embedding classifier, deduplicated in that order.
 *
 * The profile ids are always applied. A classifier failure is **not fatal** —
 * the ids before it are already persisted by then, so the article is tagged
 * with them and the error is reported (never rethrown): the same treatment the
 * embeddings step gets. Only a failure to persist anything throws, because
 * that leaves the article untagged for real.
 */
export async function resolveArticleCategories(params: {
	url: string;
	title: string | null;
	summary: string;
	windows: ArticleWindow[];
	profileId?: string | null;
	/** Ids picked in the filters panel, applied before the profile fallback. */
	forcedCategoryIds?: string[];
}): Promise<ArticleCategoryResolution> {
	const profileIds = await readProfileCategories(params.profileId);

	let classifiedIds: string[] = [];
	let classificationError: unknown = null;
	try {
		classifiedIds = await classifyArticleCategory(params);
	} catch (error) {
		classificationError = error;
	}

	const categoryIds = dedupeIds([
		...(params.forcedCategoryIds ?? []),
		...profileIds,
		...classifiedIds
	]);
	if (categoryIds.length > 0) {
		try {
			await assignCategoriesToArticle({ articleUrl: params.url, categoryIds });
		} catch (error) {
			throw new Error(`Failed to persist categories for "${params.url}"`, { cause: error });
		}
	}

	if (classificationError) {
		// The profile ids are already persisted: the run continues (to `done`)
		// without the classifier's contribution. Reported with the full cause
		// chain so the reason is in the modal, not just in the devtools.
		/* 		errorStore.report(classificationError, {
			feature: 'inference',
			userMessage: 'Category classification failed — the article kept its profile categories',
			context: { url: params.url }
		}); */
	}

	return { categoryIds, profileIds, classifiedIds };
}

/**
 * Adds forced ids to the categories an article already has, deduplicated in
 * that order. Persists only when at least one id is new, so a re-capture never
 * rewrites categorization that was already decided.
 */
export async function mergeForcedCategoryIds(url: string, forcedIds: string[]): Promise<string[]> {
	if (forcedIds.length === 0) return getArticleCategories(url);

	const current = await getArticleCategories(url);
	const merged = dedupeIds([...current, ...forcedIds]);
	if (merged.length === current.length) return current;

	try {
		await assignCategoriesToArticle({ articleUrl: url, categoryIds: merged });
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Failed to apply the selected category — the article kept its previous ones',
			context: { url },
			level: 'warn'
		});
		return current;
	}
	return merged;
}

/**
 * Adds one category id to a profile, keeping the ones it already has (the
 * assignment is replace-all). Used by music captures so every later video of
 * the channel inherits the category and is skipped by the never-analyse rule.
 *
 * Best effort: a failure is reported at warn level and never fails the run.
 */
export async function addCategoryToProfileIfMissing(
	profileId: string,
	categoryId: string
): Promise<void> {
	try {
		const current = await getProfileCategories(profileId);
		if (current.includes(categoryId)) return;
		await assignCategoriesToProfile({ profileId, categoryIds: [...current, categoryId] });
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Failed to tag the channel with the music category',
			context: { profileId },
			level: 'warn'
		});
	}
}

/** Result of the open/failure-path profile fallback. */
export interface InheritedProfileCategories {
	categoryIds: string[];
	/** `true` when the article had no categories and the profile filled them. */
	applied: boolean;
}

/**
 * Copies the categories linked to a profile onto an article that has none.
 *
 * Used by the open path and by the runner's failure path: a run that dies
 * before the category step (missing transcript, failed analysis) still leaves
 * the article tagged with its profile's categories. Best effort: failures are
 * logged and never propagated, so they cannot mask the original run error.
 */
export async function inheritProfileCategoriesIfEmpty(
	url: string,
	profileId: string | null | undefined
): Promise<InheritedProfileCategories> {
	if (!profileId) return { categoryIds: [], applied: false };

	const current = await getArticleCategories(url);
	if (current.length > 0) return { categoryIds: current, applied: false };

	let inherited: string[];
	try {
		inherited = await getProfileCategories(profileId);
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Failed to read profile categories — the article stays untagged',
			context: { profileId },
			level: 'warn'
		});
		return { categoryIds: [], applied: false };
	}
	if (inherited.length === 0) return { categoryIds: [], applied: false };

	try {
		await assignCategoriesToArticle({ articleUrl: url, categoryIds: inherited });
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Failed to inherit profile categories — the article stays untagged',
			context: { url },
			level: 'warn'
		});
		return { categoryIds: [], applied: false };
	}
	return { categoryIds: inherited, applied: true };
}
