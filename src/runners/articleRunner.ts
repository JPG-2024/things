/**
 * The article runner — the only orchestrator of the app.
 *
 * One linear pipeline per article:
 *
 *   source → raw → article → analysis → title → category → embeddings
 *
 * Every step asks "do I already have this?" before spending it (D24): an
 * existing raw file is not re-fetched, an existing thumbnail is not
 * re-downloaded, an existing analysis is not re-computed.
 */
import { articleState } from '@/stores/articleStore.svelte';
import { viewState } from '@/stores/viewStore.svelte';
import {
	assignCategoriesToArticle,
	getArticleAnalysis,
	getArticleByUrl,
	getArticleCategories,
	saveArticle,
	saveArticleAnalysis,
	setArticleError
} from '@/stores/webStore';
import {
	analyzeWindows,
	clampWindowLevel,
	WINDOW_DIVISOR_LADDER,
	type AnalysisRunOptions
} from '@/lib/utils/windowAnalysis';
import { readRawContent, writeRawContent } from '@/lib/utils/rawContent';
import {
	detectSource,
	emptySourceResult,
	fetchRawSource,
	fetchWebSource,
	fetchYouTubeSource,
	type SourceFetch,
	type SourceResult
} from '@/runners/articleSources';
import {
	addCategoryToProfileIfMissing,
	buildArticleTitle,
	inheritProfileCategoriesIfEmpty,
	mergeForcedCategoryIds,
	resolveArticleCategories,
	type ArticleCategoryResolution
} from '@/runners/shared/taskFactories';
import { isRunCancelled, throwIfRunCancelled } from '@/runners/shared/runCancellation';
import { isAutoAnalysisExcluded, isMusicAnalysisSkipped } from '@/runners/shared/analysisExclusion';
import { normalizeTitle, resolveArticleTitle } from '@/runners/shared/articleTitle';
import { shouldScrapeVideoInfo } from '@/runners/shared/videoInfoScrape';
import { findMusicCategoryId } from '@/lib/utils/categoryIds';
import { embedAnalysis } from '@/lib/utils/embeddingAnalysis';
import { errorStore } from '@/stores/errorStore.svelte';
import type { AnalysisEntity, ArticleMode, ArticleWindow } from '@/types/articleAnalysis.types';

/** Options of a run. */
export interface ArticleRunOptions {
	/**
	 * `full` runs the whole pipeline (capture + analysis).
	 * `metadata` only captures the card (title, thumbnail, domain, profile)
	 * and the body when the source gives it for free.
	 */
	mode?: ArticleMode;
	/** Body of the article, for raw sources. */
	rawText?: string;
	/** Forces the pipeline to ignore what is already stored. */
	force?: boolean;
	/**
	 * Channel already resolved by the caller (a profile refresh scrapes it
	 * once up front). The run fills the card from it instead of asking the
	 * scraper again for every video it captures.
	 */
	profile?: KnownProfile;
	/**
	 * Title the caller already knows (the channel scrape carries it). The
	 * run fills the card from it instead of waiting for the LLM title of a
	 * later `full` run.
	 */
	title?: string;
	/**
	 * Thumbnail already being downloaded by the caller (a profile refresh
	 * prefetches the batch in parallel). The run awaits it instead of
	 * downloading the same image again, serially.
	 */
	thumbnailTask?: Promise<{
		thumbnail: string;
		thumbnailSrc: string;
		mediaDirectory: string;
	} | null>;
	/**
	 * Category ids picked when the run was enqueued. The snapshot travels with
	 * the queue entry: a later filter change or navigation must not retag an
	 * article whose run is already in flight.
	 */
	forcedCategoryIds?: string[];
}

/**
 * A channel the caller already knows, in the shape the source step writes
 * into the article row. `id` carries the caller's normalization (the same
 * one `resolveYouTubeProfile` applies to a scraped id).
 */
export interface KnownProfile {
	id: string;
	profilePath: string | null;
	/** Media file name of the channel picture, downloaded by the caller. */
	profilePicture: string | null;
	/** Resolved src of `profilePicture`, for immediate rendering. */
	profilePictureSrc: string | null;
}

/** What a run produced. */
export interface ArticleRunResult {
	url: string;
	mode: ArticleMode;
	/** `true` when the run reused the stored analysis instead of recomputing it. */
	reusedAnalysis: boolean;
	/** The divisor the analysis actually executed, when there was one. */
	divisor: number | null;
}

/**
 * Streams the windows of one analysis attempt into the store.
 *
 * `onAttempt` owns the reset: an attempt (a re-run, a forced run, or a retry
 * after a context overflow) starts from an empty buffer, so the list on screen
 * never shows two generations of windows at once. The screen therefore shows
 * `0/total` until the first window lands, and `n/total` stays truthful.
 *
 * Every write is guarded by `isCurrent(url)`: a background run must not
 * repaint the article on screen (D17).
 */
function analysisStream(
	url: string
): Pick<
	AnalysisRunOptions,
	'onAttempt' | 'onWindow' | 'onFinalStart' | 'onEntities' | 'onFinalToken'
> {
	return {
		onAttempt: (total) => {
			if (!articleState.isCurrent(url)) return;
			articleState.setAnalysis({ windows: [], summary: '', entities: [], divisor: null });
			// The final block has not started: keep `finalStreaming` null so the
			// panel stays in the window pass until `onFinalStart` flips it.
			articleState.setFinalStreaming(null);
			articleState.setProgress({ done: 0, total });
		},
		onWindow: (window, index, total) => {
			if (!articleState.isCurrent(url)) return;
			const current = articleState.currentArticle.analysis;
			articleState.setAnalysis({
				windows: [...(current?.windows ?? []), window],
				summary: current?.summary ?? '',
				entities: current?.entities ?? [],
				divisor: null
			});
			articleState.setProgress({ done: index + 1, total });
		},
		onEntities: (entities) => {
			if (!articleState.isCurrent(url)) return;
			const current = articleState.currentArticle.analysis;
			articleState.setAnalysis({
				windows: current?.windows ?? [],
				summary: current?.summary ?? '',
				entities,
				divisor: current?.divisor ?? null
			});
		},
		onFinalStart: () => {
			if (!articleState.isCurrent(url)) return;
			articleState.setFinalStreaming('');
		},
		onFinalToken: (token) => {
			if (!articleState.isCurrent(url)) return;
			articleState.appendFinalToken(token);
		}
	};
}

/**
 * Fetches what the source of an article can give for free.
 *
 * The body is only fetched when it is not already stored: an existing raw
 * file means the article does not have to be downloaded again (D24).
 *
 * The card (thumbnail, favicon, channel) comes back as `decoration`: it is
 * already in flight when this resolves, but the caller does not have to wait
 * for it, so the analysis only queues behind the body.
 */
async function collectSource(
	url: string,
	options: {
		mode: ArticleMode;
		force: boolean;
		rawText?: string;
		existingThumbnail?: string | null;
		profile?: KnownProfile;
		title?: string;
		/** Only fresh/forced runs without a stored title may scrape video info. */
		scrapeInfo: boolean;
		/** Forwarded to the web and YouTube sources: paints the thumbnail on
		 * download. */
		onThumbnail?: (thumbnail: string, thumbnailSrc: string) => void;
	}
): Promise<SourceFetch> {
	const source = detectSource(url);

	if (source === 'raw') {
		return {
			source: await fetchRawSource(options.rawText ?? ''),
			decoration: Promise.resolve<Partial<SourceResult>>({})
		};
	}

	// A stored raw file means the body is already here: no re-fetch.
	const storedText = options.force ? null : await readRawContent(url);

	if (source === 'youtube') {
		return fetchYouTubeSource(url, {
			includeTranscript: options.mode === 'full',
			storedText,
			existingThumbnail: options.existingThumbnail,
			profile: options.profile,
			title: options.title,
			scrapeInfo: options.scrapeInfo,
			onThumbnail: options.onThumbnail
		});
	}

	// The body is reused. The thumbnail is only downloaded when it is missing.
	if (storedText && options.existingThumbnail) {
		return {
			source: { ...emptySourceResult(), text: storedText },
			decoration: Promise.resolve({})
		};
	}

	return fetchWebSource(url, {
		existingThumbnail: options.existingThumbnail,
		onThumbnail: options.onThumbnail
	});
}

/**
 * Runs the pipeline for one article.
 *
 * The run always persists what it produces, but it only writes to the store
 * while its url is still the one on screen (D17): a run that finishes after
 * the user navigated away must not repaint the current article.
 *
 * The card (thumbnail, favicon, channel) is decoration: it is fetched in
 * parallel with the body, painted as soon as it lands and persisted when the
 * run ends, so the analysis never queues behind it.
 */
export async function runArticle(
	url: string,
	options: ArticleRunOptions = {}
): Promise<ArticleRunResult> {
	const force = options.force === true;

	// Cancelled before it even started (the article was deleted while queued):
	// bail out so the pipeline cannot capture it again.
	throwIfRunCancelled(url);

	const existing = await getArticleByUrl(url);
	// A row that does not exist yet cannot have an analysis: skip the read.
	const existingAnalysis = force || !existing ? null : await getArticleAnalysis(url);
	const storedTitle = normalizeTitle(existing?.title);
	const callerTitle = normalizeTitle(options.title);
	const scrapeVideoInfo = shouldScrapeVideoInfo({
		storedTitle,
		callerTitle,
		hasExisting: existing !== null,
		force
	});

	// Music is never analysed. The mode is downgraded *before* the source step
	// on purpose: `collectSource` only requests the transcript in `full` mode,
	// so this is what keeps a music video from costing one extra request. An
	// explicit `force` (the card's refresh icon) still wins, like the
	// configured exclusion below.
	let mode: ArticleMode = options.mode ?? 'full';
	if (
		mode === 'full' &&
		!force &&
		(await isMusicAnalysisSkipped({
			url,
			// The caller may already know the channel (a profile refresh): the
			// decoration has not resolved one yet at this point.
			profileId: existing?.profile ?? options.profile?.id ?? null,
			forcedCategoryIds: options.forcedCategoryIds ?? []
		}))
	) {
		mode = 'metadata';
	}

	// The caller may already be downloading the thumbnail of this run (a
	// profile refresh prefetches the whole batch in parallel). Waiting here
	// costs nothing: the download is in flight and would otherwise happen
	// serially in the source step.
	const prefetchedThumbnail = options.thumbnailTask
		? await options.thumbnailTask.catch(() => null)
		: null;

	// --- 1. SOURCE -------------------------------------------------------
	// Pipeline progress only mirrors on the article on screen: a background
	// run must not touch the state of a different open article.
	if (articleState.isCurrent(url)) {
		articleState.setStep('source');
		articleState.setStatus('running');
	}

	// A freshly downloaded YouTube thumbnail is painted by `onThumbnail` as
	// soon as the file exists, but the source itself carries no thumbnail: it
	// arrives with the decoration (alongside the slow channel scrape). Keep
	// the painted value here so composing the card below cannot overwrite it
	// with null, which would blank the <img> until the decoration resolves.
	const paintedThumbnail: { current: { thumbnail: string; thumbnailSrc: string } | null } = {
		current: null
	};

	const { source, decoration, videoInfo } = await collectSource(url, {
		mode,
		force,
		rawText: options.rawText,
		existingThumbnail: prefetchedThumbnail?.thumbnail ?? existing?.thumbnail ?? null,
		profile: options.profile,
		title: options.title,
		scrapeInfo: scrapeVideoInfo,
		// The file exists as soon as it is downloaded: painting it here keeps
		// the media column from waiting for the rest of the card (channel
		// scrape), which is the slowest part.
		onThumbnail: (thumbnail, thumbnailSrc) => {
			paintedThumbnail.current = { thumbnail, thumbnailSrc };
			if (!articleState.isCurrent(url)) return;
			articleState.setThumbnail(thumbnail, thumbnailSrc);
		}
	}).catch(async (error): Promise<SourceFetch> => {
		// The extraction failed: remember it on the row so opening the article
		// does not force the fetch over and over (`open()` skips the pipeline
		// while the marker is set; the refresh icon retries). A minimal row is
		// written when none exists yet, so a fresh capture remembers it too.
		// A deleted article is never resurrected by the marker write.
		if (!isRunCancelled(url)) {
			const message = error instanceof Error ? error.message : String(error);
			await saveArticle(url, {});
			await setArticleError(url, message);
		}
		throw error;
	});

	// This run got the source: a failure remembered by an earlier run is stale.
	if (existing?.errorMessage) {
		await setArticleError(url, null);
	}

	// The card decoration is already in flight when the body arrives and is
	// painted as soon as it lands: the analysis only needs `source.text`, so
	// it never queues behind a thumbnail, a favicon or a channel scrape. The
	// row itself is written by the `finally` below, which also covers the runs
	// that fail, so the card is persisted exactly once and in order.
	const decorationTask = decoration
		.then((partial) => {
			if (articleState.isCurrent(url)) {
				if (partial.thumbnail && partial.thumbnailSrc) {
					articleState.setThumbnail(partial.thumbnail, partial.thumbnailSrc);
				}
				if (!storedTitle && partial.title && !articleState.currentArticle.title) {
					articleState.setTitle(partial.title);
				}
				if (partial.profilePictureSrc) {
					articleState.setProfile(partial.profile ?? source.profile, partial.profilePictureSrc);
				}
			}
			return partial;
		})
		.catch((error): Partial<SourceResult> => {
			console.warn(`[articleRunner] card decoration failed for "${url}"`, error);
			return {};
		});

	const text = source.text;
	// The early paint wins over an absent source thumbnail: without this
	// fallback a first-time capture would clear the thumbnail that
	// `onThumbnail` just painted, blinking the player until `decorationTask`
	// lands (which can be well into the analysis).
	const thumbnail =
		source.thumbnail ??
		paintedThumbnail.current?.thumbnail ??
		prefetchedThumbnail?.thumbnail ??
		existing?.thumbnail ??
		null;
	const thumbnailSrc =
		source.thumbnailSrc ??
		paintedThumbnail.current?.thumbnailSrc ??
		prefetchedThumbnail?.thumbnailSrc ??
		existing?.thumbnailSrc ??
		null;
	const mediaDirectory =
		source.mediaDirectory ??
		prefetchedThumbnail?.mediaDirectory ??
		existing?.mediaDirectory ??
		null;
	// The caller may already know the channel (a profile refresh scraped it
	// once): using it here keeps the decoration from reporting it as new.
	const profile = source.profile ?? options.profile?.id ?? existing?.profile ?? null;
	const profilePictureSrc =
		source.profilePictureSrc ??
		options.profile?.profilePictureSrc ??
		existing?.profilePictureSrc ??
		null;
	let title = resolveArticleTitle({
		storedTitle,
		fallbackTitle: callerTitle ?? source.title
	});
	let date = source.date ?? existing?.date ?? null;

	// The watch-page scrape for title/date is never awaited in front of the
	// analysis: metadata runs await it before saving the card, full runs at the
	// TITLE step, and a failed run applies whatever landed by the `finally`.
	let videoInfoApplied = false;
	async function resolveVideoInfo(): Promise<void> {
		if (!videoInfo || videoInfoApplied) return;
		videoInfoApplied = true;
		const info = await videoInfo.catch(() => null);
		if (!info) return;
		title = resolveArticleTitle({
			storedTitle,
			scrapedTitle: info.title,
			fallbackTitle: title
		});
		const publishedAt = normalizeTitle(info.publishedAt);
		if (publishedAt) date = publishedAt;
	}

	// Last title/date written to the row; the `finally` compares against this
	// to avoid a second upsert when nothing new landed.
	let persistedTitle: string | null = existing?.title ?? null;
	let persistedDate: string | null = existing?.date ?? null;

	// What the card already had is painted now; the pieces still being
	// downloaded are painted by `decorationTask`. Guarded like every other
	// store write: a background run must not repaint another article (D17).
	if (articleState.isCurrent(url)) {
		articleState.setThumbnail(thumbnail, thumbnailSrc);
		if (profilePictureSrc !== null) {
			articleState.setProfile(profile, profilePictureSrc);
		}
		if (source.chapters !== undefined) {
			articleState.setChapters(source.chapters);
		}
	}

	try {
		// --- 2. RAW ------------------------------------------------------
		// The body is only stored when the source gave it for free.
		throwIfRunCancelled(url);
		if (articleState.isCurrent(url)) {
			articleState.setStep('raw');
		}
		if (text) {
			await writeRawContent(url, text);
		}

		// --- 3. ARTICLE --------------------------------------------------
		// A delete that landed while the body was being fetched must not be
		// undone by re-inserting the row here.
		throwIfRunCancelled(url);
		if (articleState.isCurrent(url)) {
			articleState.setStep('article');
		}
		// Profiles tagged with a configured excluded category are captured but
		// never analysed automatically (Settings → Analysis → Exclude auto
		// analysis). The body is already stored above, so an explicit analysis
		// rerun still has text to work with.
		// An explicit `force` (the card's refresh icon) wins over the exclusion:
		// it is a per-article user action asking for the analysis to be redone.
		const skipAutoAnalysis = mode === 'full' && !force && (await isAutoAnalysisExcluded(profile));
		const effectiveMode: ArticleMode = skipAutoAnalysis ? 'metadata' : mode;

		// A metadata capture has no LLM title step, so the watch-page scrape
		// must land before the card is saved and the run returns.
		if (effectiveMode === 'metadata') {
			await resolveVideoInfo();
		}
		// The scrape above can take seconds: a delete that landed meanwhile
		// must not be undone by the upsert below.
		throwIfRunCancelled(url);

		// The row was just read: hand it over so the upsert does not query it
		// again.
		await saveArticle(
			url,
			{
				title,
				thumbnail,
				directory: mediaDirectory,
				profile,
				date,
				mode: effectiveMode === 'metadata' ? 'metadata' : undefined,
				...(source.chapters !== undefined ? { chapters: source.chapters } : {})
			},
			existing
		);
		persistedTitle = title;
		persistedDate = date;
		if (effectiveMode === 'metadata' && title && articleState.isCurrent(url)) {
			articleState.setTitle(title);
		}

		// A `metadata` run stops here: the article is captured and pending.
		if (effectiveMode === 'metadata') {
			// The profile already carries the excluded category (e.g. music):
			// inherit it without an LLM call so the card stays tagged.
			//
			// The channel of a fresh YouTube capture only arrives through the
			// decoration (the source carries only the body), so `profile` is
			// still null here. Fall back to the decoration like the full and
			// failure paths do: otherwise the inherit is a no-op, the row is
			// saved with a profile but no categories, and category-pinned
			// lists (Music tab, category page) cannot show it until the
			// article is analysed in PostView. The run's `finally` awaits the
			// same task before it can end, so this costs no extra time.
			// A delete can land while the decoration resolves: a cancelled run
			// never writes links (mirrors the failure path below).
			if (!isRunCancelled(url)) {
				const categoryProfile = profile ?? (await decorationTask).profile ?? null;
				await inheritProfileCategoriesIfEmpty(url, categoryProfile);
				// The picked category is part of the capture, not the analysis:
				// a `metadata` run skips the classifier, but the card must still
				// show up in the category page the user captured it from.
				const categoryIds = await mergeForcedCategoryIds(url, options.forcedCategoryIds ?? []);
				if (categoryIds.length > 0 && articleState.isCurrent(url)) {
					articleState.setCategories(categoryIds);
				}

				// A music capture tags its channel too: every later video of it
				// then inherits the category and is skipped by the never-analyse
				// rule, even when it is captured from another tab.
				const musicId = findMusicCategoryId(viewState.categories);
				if (musicId && categoryIds.includes(musicId) && categoryProfile) {
					await addCategoryToProfileIfMissing(categoryProfile, musicId);
				}
			}
			if (articleState.isCurrent(url)) {
				articleState.setStatus('done');
				articleState.setStep(null);
			}
			return { url, mode, reusedAnalysis: false, divisor: existingAnalysis?.divisor ?? null };
		}

		// --- 4. ANALYSIS -------------------------------------------------
		let windows: ArticleWindow[] = existingAnalysis?.windows ?? [];
		let summary = existingAnalysis?.summary ?? '';
		let entities: AnalysisEntity[] = existingAnalysis?.entities ?? [];
		let divisor = existingAnalysis?.divisor ?? null;
		let reusedAnalysis = false;

		const hasUsableAnalysis =
			!force && existingAnalysis !== null && existingAnalysis.windows.length > 0;

		if (hasUsableAnalysis) {
			reusedAnalysis = true;
		} else {
			throwIfRunCancelled(url);
			if (articleState.isCurrent(url)) {
				articleState.setStep('analysis');
				articleState.setStatus('running');
			}

			const body = text ?? (await readRawContent(url)) ?? '';
			if (!body.trim()) {
				// The article row was already saved with its metadata; the error
				// only tells why there is no analysis behind it. Like an
				// extraction failure it is remembered on the row: opening the
				// article again must not force the fetch until the user
				// refreshes.
				const message =
					detectSource(url) === 'youtube'
						? `No captions or transcript available for "${url}"`
						: `Article "${url}" has no body to analyse`;
				if (!isRunCancelled(url)) {
					await setArticleError(url, message);
				}
				throw new Error(message);
			}

			const level = clampWindowLevel(viewState.windowLevel);
			const requestedDivisor = WINDOW_DIVISOR_LADDER[level];
			// Web articles split by markdown headings: no knob, no clamp.
			const splitByHeaders = detectSource(url) === 'web';

			const analysis = await analyzeWindows(body, {
				divisor: splitByHeaders ? null : requestedDivisor,
				splitByHeaders,
				model: viewState.aiModel,
				...analysisStream(url)
			});

			windows = analysis.windows;
			summary = analysis.summary;
			entities = analysis.entities;
			divisor = analysis.divisor;

			// The delete can land in the middle of a long analysis: persisting
			// the windows now would resurrect the row.
			throwIfRunCancelled(url);
			await saveArticleAnalysis({ url, summary, divisor, windows, entities });
		}

		if (articleState.isCurrent(url)) {
			articleState.setAnalysis({ windows, summary, divisor, entities });
			articleState.setFinalStreaming(null);
		}

		// --- 5. TITLE ----------------------------------------------------
		if (articleState.isCurrent(url)) {
			articleState.setStep('title');
		}
		// A stored title is final (the article was already processed). A fresh
		// watch-page title is kept too; the LLM only fills a titleless article.
		throwIfRunCancelled(url);
		await resolveVideoInfo();
		if (!title && scrapeVideoInfo) {
			// Watch-page info failed: the channel scrape title is still a real
			// scraped title and, when present, keeps the LLM out of the picture.
			const partial = await decorationTask;
			title = normalizeTitle(partial.title);
		}
		throwIfRunCancelled(url);
		if (title && (title !== persistedTitle || date !== persistedDate)) {
			await saveArticle(url, {
				title,
				...(date !== persistedDate ? { date } : {})
			});
			persistedTitle = title;
			persistedDate = date;
		}
		if (title && articleState.isCurrent(url)) {
			articleState.setTitle(title);
		}
		if (!title) {
			const generatedTitle = await buildArticleTitle(summary);
			if (generatedTitle) {
				title = generatedTitle;
				throwIfRunCancelled(url);
				await saveArticle(url, {
					title,
					...(date !== persistedDate ? { date } : {})
				});
				persistedTitle = title;
				persistedDate = date;
				if (articleState.isCurrent(url)) {
					articleState.setTitle(generatedTitle);
				}
			}
		}

		// --- 6. CATEGORY -------------------------------------------------
		if (articleState.isCurrent(url)) {
			articleState.setStep('category');
		}
		// The database is the source of truth for the categories of an article.
		let categories = await getArticleCategories(url);

		// The category is only auto-classified when the article has none (D5).
		if (categories.length === 0) {
			throwIfRunCancelled(url);
			// A fresh YouTube capture resolves its channel as decoration, so the
			// local `profile` can still be null here. The decoration task is
			// already in flight (and awaited at the end of the run), so waiting
			// for it costs nothing and gives the fallback its profile id.
			const categoryProfile = profile ?? (await decorationTask).profile ?? null;
			throwIfRunCancelled(url);
			let resolution: ArticleCategoryResolution;
			try {
				resolution = await resolveArticleCategories({
					url,
					title,
					summary,
					entities,
					profileId: categoryProfile,
					// Snapshot taken when the entry was enqueued: a filter change
					// mid-run must not retag this article.
					forcedCategoryIds: options.forcedCategoryIds ?? []
				});
			} catch (error) {
				// The profile ids may already be persisted even when the
				// classifier failed: repaint them so the pills stay truthful
				// before the run fails.
				const persisted = await getArticleCategories(url);
				if (persisted.length > 0 && articleState.isCurrent(url)) {
					articleState.setCategories(persisted);
				}
				throw error;
			}
			if (resolution.categoryIds.length > 0) {
				categories = resolution.categoryIds;
				if (articleState.isCurrent(url)) {
					articleState.setCategories(resolution.categoryIds);
				}
			}
		}

		// --- 7. EMBEDDINGS -----------------------------------------------
		if (viewState.embeddingsEnabled) {
			throwIfRunCancelled(url);
			if (articleState.isCurrent(url)) {
				articleState.setStep('embeddings');
			}
			try {
				// `profile_id` is the bucket the profile page uses: the channel for
				// a video, the domain for a web article. Storing only the channel
				// would drop every web article out of a domain-scoped retrieval.
				await embedAnalysis({
					url,
					windows,
					categories,
					profileId: profile ?? source.domain ?? existing?.domain ?? undefined
				});
			} catch (error) {
				// Non-fatal: the article keeps its analysis (and its `done`), it
				// just has no vectors. Reported so the gap is not console-only.
				errorStore.report(error, {
					feature: 'inference',
					userMessage: 'Embedding indexing failed — the article was saved without vectors',
					context: { url }
				});
			}
		}

		if (articleState.isCurrent(url)) {
			articleState.setStatus('done');
			articleState.setStep(null);
		}

		return { url, mode, reusedAnalysis, divisor };
	} catch (error) {
		if (articleState.isCurrent(url)) articleState.setFinalStreaming(null);
		// A run that dies before the category step (missing transcript, failed
		// analysis) must not lose the profile fallback: the article still
		// belongs to its channel or domain.
		if (!isRunCancelled(url)) {
			const categoryProfile = profile ?? (await decorationTask).profile ?? null;
			const { categoryIds, applied } = await inheritProfileCategoriesIfEmpty(url, categoryProfile);
			if (applied && articleState.isCurrent(url)) {
				articleState.setCategories(categoryIds);
			}
			// The profile fallback covers the channel/domain ids; the category
			// picked in the filters panel is applied on top of it.
			await assignForcedFilterCategory(url, options.forcedCategoryIds ?? []);
		}
		throw error;
	} finally {
		// --- CARD --------------------------------------------------------
		// The decorated card is written once the run is over (success or
		// failure): step 3 stored whatever the source already had, and this
		// fills in the thumbnail, the media folder and the channel. Only the
		// fields the decoration actually produced are written again.
		//
		// A deleted article is skipped entirely: this write is the last one of
		// the run and re-inserting the row here is exactly what made a deleted
		// card come back after its run ended.
		if (!isRunCancelled(url)) {
			// A source scrape may still be in flight when the run failed before
			// the TITLE step: land whatever it produced on the card.
			await resolveVideoInfo();
			const partial = await decorationTask;
			// A stored or scraped title is authoritative; the decoration only
			// fills a gap when the run has none.
			const decoratedTitle = title ?? partial.title ?? null;
			// Only values that were not already persisted are worth a second
			// write: a prefetched thumbnail or a channel resolved by the caller
			// is already on the row, and rewriting it would cost an upsert (and
			// its read) per article for nothing.
			const decorated =
				(decoratedTitle !== null && decoratedTitle !== persistedTitle) ||
				date !== persistedDate ||
				(partial.thumbnail !== undefined && partial.thumbnail !== thumbnail) ||
				(partial.mediaDirectory !== undefined && partial.mediaDirectory !== mediaDirectory) ||
				(partial.profile !== undefined && partial.profile !== profile);

			if (decorated && !isRunCancelled(url)) {
				await saveArticle(url, {
					title: decoratedTitle,
					thumbnail: partial.thumbnail ?? thumbnail,
					directory: partial.mediaDirectory ?? mediaDirectory,
					profile: partial.profile ?? profile,
					date
				});
			}
		}
	}
}

/**
 * Tags the article with the categories captured when its run was enqueued,
 * but only when the run ended with none.
 *
 * Failure path only: the success path carries the same snapshot through
 * `resolveArticleCategories`. Best effort — a failure is reported at warn
 * level so it never masks the run error that is about to be rethrown.
 */
async function assignForcedFilterCategory(url: string, forcedIds: string[]): Promise<void> {
	if (forcedIds.length === 0) return;

	try {
		const current = await getArticleCategories(url);
		if (current.length > 0) return;
		await assignCategoriesToArticle({ articleUrl: url, categoryIds: forcedIds });
		if (articleState.isCurrent(url)) {
			articleState.setCategories(forcedIds);
		}
	} catch (error) {
		errorStore.report(error, {
			feature: 'db',
			userMessage: 'Failed to assign the selected filter category — the article stays untagged',
			context: { url },
			level: 'warn'
		});
	}
}

/**
 * Re-runs only the analysis of an article: the windows.
 *
 * The body is read from the raw file (no re-fetch), a stored title is kept
 * (a titleless article gets one generated from the new summary), and the
 * category is never overwritten: a rerun must not move the article to another
 * category.
 */
export async function rerunArticleAnalysis(
	url: string,
	options: { windowLevel?: number } = {}
): Promise<ArticleRunResult> {
	throwIfRunCancelled(url);
	const body = (await readRawContent(url)) ?? '';
	if (!body.trim()) {
		throw new Error(`Article "${url}" has no body to analyse`);
	}

	const level = clampWindowLevel(options.windowLevel ?? viewState.windowLevel);
	const requestedDivisor = WINDOW_DIVISOR_LADDER[level];
	const splitByHeaders = detectSource(url) === 'web';

	throwIfRunCancelled(url);
	if (articleState.isCurrent(url)) {
		articleState.setStep('analysis');
		articleState.setStatus('running');
	}

	let analysis: Awaited<ReturnType<typeof analyzeWindows>>;
	try {
		analysis = await analyzeWindows(body, {
			divisor: splitByHeaders ? null : requestedDivisor,
			splitByHeaders,
			model: viewState.aiModel,
			...analysisStream(url)
		});
	} catch (error) {
		if (articleState.isCurrent(url)) articleState.setFinalStreaming(null);
		throw error;
	}

	throwIfRunCancelled(url);
	await saveArticleAnalysis({
		url,
		summary: analysis.summary,
		divisor: analysis.divisor,
		windows: analysis.windows,
		entities: analysis.entities
	});

	if (articleState.isCurrent(url)) {
		articleState.setAnalysis({
			windows: analysis.windows,
			summary: analysis.summary,
			divisor: analysis.divisor,
			entities: analysis.entities
		});
		articleState.setFinalStreaming(null);
	}

	// A stored title is final: a rerun of the analysis never scrapes or
	// replaces it, and the category is left untouched on purpose. Only a
	// titleless article gets one generated from the new summary.
	throwIfRunCancelled(url);
	const existing = await getArticleByUrl(url);
	const storedTitle = normalizeTitle(existing?.title);
	if (!storedTitle) {
		if (articleState.isCurrent(url)) {
			articleState.setStep('title');
		}
		const generatedTitle = await buildArticleTitle(analysis.summary);
		if (generatedTitle) {
			throwIfRunCancelled(url);
			await saveArticle(url, { title: generatedTitle });
			if (articleState.isCurrent(url)) {
				articleState.setTitle(generatedTitle);
			}
		}
	}

	if (articleState.isCurrent(url)) {
		articleState.setStatus('done');
		articleState.setStep(null);
	}

	return { url, mode: 'full', reusedAnalysis: false, divisor: analysis.divisor };
}
