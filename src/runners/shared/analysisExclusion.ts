/**
 * Automatic-analysis exclusion.
 *
 * A profile (channel or domain) tagged with one of the category ids configured
 * in Settings → Analysis → "Exclude auto analysis" is captured without running
 * the LLM pipeline. The decision is made by the runner before its analysis
 * step, so an explicit analysis rerun is still possible.
 */
import { errorStore } from '@/stores/errorStore.svelte';
import { viewState } from '@/stores/viewStore.svelte';
import { getArticleCategories, getProfileCategories } from '@/stores/webStore';
import { findMusicCategoryId, hasExcludedCategory } from '@/lib/utils/categoryIds';

/**
 * Reads the category ids linked to a profile and checks them against the
 * configured exclusion list.
 *
 * Best effort: a failed read falls back to "analyse", so a database hiccup
 * never silently drops an analysis.
 */
export async function isAutoAnalysisExcluded(
	profileId: string | null | undefined
): Promise<boolean> {
	const excluded = viewState.autoAnalysisExcludedCategoryIds;
	if (!profileId || excluded.length === 0) return false;

	try {
		const profileCategoryIds = await getProfileCategories(profileId);
		return hasExcludedCategory(profileCategoryIds, excluded);
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Could not read the categories of a profile — the article will be analysed',
			context: { profileId },
			level: 'warn'
		});
		return false;
	}
}

/**
 * Music is never analysed: the article is audio, so there is no summary worth
 * generating and no transcript worth fetching. Unlike the configured
 * exclusion above (which keeps the body and only skips the LLM steps), this
 * check runs before the source step so the transcript request never happens.
 *
 * The category can come from three places, all checked: the ids the capture
 * was enqueued with (the music tab), the article itself (a previous capture or
 * a manual tag) and its profile (a channel already tagged as music).
 *
 * Best effort: a failed read just means "analyse", so a database hiccup never
 * silently drops an article the user wanted analysed.
 */
export async function isMusicAnalysisSkipped(params: {
	url: string;
	profileId?: string | null;
	forcedCategoryIds?: string[];
}): Promise<boolean> {
	const musicId = findMusicCategoryId(viewState.categories);
	if (!musicId) return false;

	if (params.forcedCategoryIds?.includes(musicId)) return true;

	try {
		const articleCategoryIds = await getArticleCategories(params.url);
		if (articleCategoryIds.includes(musicId)) return true;
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Could not read the categories of an article — it will be analysed',
			context: { url: params.url },
			level: 'warn'
		});
	}

	if (!params.profileId) return false;

	try {
		const profileCategoryIds = await getProfileCategories(params.profileId);
		return profileCategoryIds.includes(musicId);
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Could not read the categories of a profile — the article will be analysed',
			context: { profileId: params.profileId },
			level: 'warn'
		});
		return false;
	}
}
