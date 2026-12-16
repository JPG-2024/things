/**
 * The article manager: a sequential queue of articles.
 *
 * One article at a time, because the `llama-server` is local and single
 * threaded: running two analyses in parallel would only destroy its context
 * cache and double the memory peak.
 *
 * `open()` paints whatever is already cached and only enqueues the missing
 * work; `refresh()` jumps the queue and redoes everything.
 */
import { articleState } from '@/stores/articleStore.svelte';
import { articleFilters, viewState } from '@/stores/viewStore.svelte';
import { runArticle, type ArticleRunOptions } from '@/runners/articleRunner';
import { detectSource } from '@/runners/articleSources';
import { findMusicCategoryId } from '@/lib/utils/categoryIds';
import {
	inheritProfileCategoriesIfEmpty,
	resolveArticleCategories
} from '@/runners/shared/taskFactories';
import { ensureAudioContext } from '@/lib/audioContextManager';
import { normalizeYouTubeUrl } from '@/lib/utils/youtube/helpers';
import {
	getArticleAnalysis,
	getArticleByUrl,
	getArticleCategories,
	type ArticleRecord
} from '@/stores/webStore';
import {
	cancelRun,
	isRunCancelled,
	isRunCancelledError,
	resumeRun
} from '@/runners/shared/runCancellation';
import { errorStore } from '@/stores/errorStore.svelte';
import { loadingStore } from '@/stores/loadingStore.svelte';
import type { AnalysisEntity, ArticleMode, ArticleWindow } from '@/types/articleAnalysis.types';

/** One queued article. */
interface QueueEntry {
	url: string;
	/**
	 * `run` runs the whole pipeline, `analysis` re-runs only the windows and
	 * the title, `chapters` summarizes every video chapter, `chapter` only one.
	 */
	kind: 'run' | 'analysis' | 'chapters' | 'chapter';
	options: ArticleRunOptions;
	/** Window level of an `analysis` entry. */
	windowLevel?: number;
	/** Original chapter index of a `chapter` entry. */
	chapterIndex?: number;
	/** `refresh` jumps the queue. */
	priority: boolean;
}

/** What the manager is currently working on. */
export interface ActiveRun {
	url: string;
	kind: QueueEntry['kind'];
	mode: ArticleMode;
	step: string | null;
	done: number;
	total: number;
}

class ArticleManager {
	queue = $state<QueueEntry[]>([]);
	active = $state<ActiveRun | null>(null);

	private draining = false;

	/** Batch-end subscribers; each caller keeps its own unsubscribe. */
	private drainSubscribers: Array<() => void | Promise<void>> = [];

	constructor() {
		// Keeps `active` in sync with the step and the progress of the run.
		// A root effect is used because the manager lives outside the
		// component tree.
		$effect.root(() => {
			$effect(() => {
				// Reading the store fields is what registers this effect.
				void articleState.currentArticle.step;
				void articleState.currentArticle.progress;
				void articleState.currentArticle.chapterRun;
				this.syncActive();
			});
		});
	}

	/** Number of articles waiting in the queue. */
	get pending(): number {
		return this.queue.length;
	}

	/**
	 * True while the manager is processing anything: the active run plus
	 * everything still waiting in the queue. This is the single "start →
	 * end" signal for consumers (the topbar status line).
	 */
	get processing(): boolean {
		return this.queue.length > 0 || this.active !== null;
	}

	/**
	 * Registers a batch-end subscriber: it fires once the queue drains with
	 * no run active, right before the list caches repaint. A callback that
	 * writes to the database is therefore reflected by that repaint. Every
	 * fired subscriber is awaited; a standing one fires on every batch. The
	 * returned function unsubscribes.
	 */
	afterDrain(callback: () => void | Promise<void>): () => void {
		this.drainSubscribers.push(callback);
		return () => {
			this.drainSubscribers = this.drainSubscribers.filter((cb) => cb !== callback);
		};
	}

	/** Fires the batch-end subscribers, awaiting each and isolating failures. */
	private async fireDrainSubscribers(): Promise<void> {
		for (const callback of [...this.drainSubscribers]) {
			try {
				await callback();
			} catch (error) {
				errorStore.report(error, {
					feature: 'runner',
					userMessage: 'A post-batch hook failed',
					level: 'warn'
				});
			}
		}
	}

	/**
	 * Opens an article: paints the cached data immediately and enqueues the
	 * missing analysis.
	 *
	 * `options` are forwarded to the queued run so raw sources can pass
	 * their body along with the enqueue.
	 */
	async open(url: string, options: ArticleRunOptions = {}): Promise<void> {
		// One canonical form of the url for the store, the lookups and the
		// queue: a row saved under another form of the same url is found.
		url = this.canonical(url);
		// Opening is an explicit "process this again": a previous delete must
		// not keep the new run aborted.
		resumeRun(url);
		articleState.begin(url);

		const article = await getArticleByUrl(url);
		if (article) {
			this.paintArticle(article);
		}

		const analysis = await getArticleAnalysis(url);
		if (analysis && (analysis.windows.length > 0 || Boolean(analysis.summary?.trim()))) {
			// The article is already analysed: nothing to do (D15).
			this.paintAnalysis(
				analysis.windows,
				analysis.summary ?? '',
				analysis.entities,
				analysis.divisor
			);
			articleState.setStatus('done');
			// The pipeline only runs on a full process, and this open skips it:
			// an article with no categories is categorised here instead (profile
			// first, then the classifier).
			await this.categoriseAnalysedArticle(url, article, analysis);
			// No run will end later, so the view must not wait for one.
			// `loaded` is deliberately NOT raised here: the topbar sweep only
			// fires when a full process ends, never on plain opens.
			viewState.loading = false;
			return;
		}

		// A failure the pipeline remembered (a failed extraction, a missing
		// transcript): opening must not force the same step again on every
		// visit. The article is painted as-is and only an explicit refresh
		// (the icon in the layout) re-runs it, clearing the marker on success.
		if (article?.errorMessage) {
			articleState.setStatus('error', article.errorMessage);
			// A failed run never reached the category step: the profile fallback
			// still applies, so the article is tagged even without an analysis.
			await this.applyProfileCategoriesIfEmpty(url, article);
			viewState.loading = false;
			return;
		}

		// An article captured but not analysed is completed on open (D25):
		// opening always runs the full pipeline.
		this.enqueue(url, { mode: 'full', ...options });
	}

	/**
	 * Re-runs an article from scratch: the body, the thumbnail and the
	 * analysis are all redone. The run jumps the queue.
	 */
	refresh(url: string): void {
		url = this.canonical(url);
		resumeRun(url);
		this.queue = this.queue.filter((entry) => entry.url !== url);
		this.queue.unshift({
			url,
			kind: 'run',
			options: {
				mode: 'full',
				force: true,
				forcedCategoryIds: articleFilters.ids('categories')
			},
			priority: true
		});
		this.drain();
	}

	/** Enqueues an article. */
	enqueue(url: string, options: ArticleRunOptions = {}): void {
		// Normalizing before the dedupe keeps the queue free of duplicate
		// entries for the same article under different url forms.
		url = this.canonical(url);
		resumeRun(url);

		// A capture made from the music tab is born music: the category is
		// part of the capture (the card must show up in the list it was pasted
		// from) and it also pins the run to `metadata`, so the transcript is
		// never requested. The mode is forced after `...options`, because
		// `open()` arrives here with a `full` mode.
		const musicId =
			viewState.activeProfileArticleTab === 'music'
				? findMusicCategoryId(viewState.categories)
				: null;
		const musicCapture = musicId !== null && detectSource(url) === 'youtube';
		const forcedCategoryIds = articleFilters.ids('categories');
		if (musicCapture && !forcedCategoryIds.includes(musicId)) forcedCategoryIds.push(musicId);

		const existing = this.queue.findIndex((entry) => entry.url === url);
		const entry: QueueEntry = {
			url,
			kind: 'run',
			options: {
				mode: 'full',
				// Taken here, not at the category step: the filter can change
				// while this entry waits in the queue.
				forcedCategoryIds,
				...options,
				...(musicCapture ? { mode: 'metadata' } : {})
			},
			priority: false
		};

		if (existing === -1) {
			this.queue.push(entry);
		} else {
			this.queue[existing] = entry;
		}

		this.drain();
	}

	/**
	 * Re-runs only the analysis (windows) and the title of an article, without
	 * touching the source, the thumbnail or the category.
	 *
	 * It goes through the queue: the local inference server runs one analysis
	 * at a time.
	 */
	rerunAnalysis(url: string, options: { windowLevel?: number } = {}): void {
		url = this.canonical(url);
		resumeRun(url);
		this.queue = this.queue.filter((entry) => !(entry.url === url && entry.kind === 'analysis'));
		this.queue.push({
			url,
			kind: 'analysis',
			options: { mode: 'full' },
			windowLevel: options.windowLevel,
			priority: false
		});

		this.drain();
	}

	/** Queues the full chapters analysis of a YouTube article. */
	summarizeChapters(url: string): void {
		url = this.canonical(url);
		resumeRun(url);
		this.queue = this.queue.filter(
			(entry) => !(entry.url === url && (entry.kind === 'chapters' || entry.kind === 'chapter'))
		);
		this.queue.push({
			url,
			kind: 'chapters',
			options: { mode: 'full' },
			priority: false
		});
		this.drain();
	}

	/** Queues the summary of one chapter of a YouTube article. */
	summarizeChapter(url: string, chapterIndex: number): void {
		url = this.canonical(url);
		resumeRun(url);
		this.queue = this.queue.filter(
			(entry) =>
				!(entry.url === url && entry.kind === 'chapter' && entry.chapterIndex === chapterIndex)
		);
		this.queue.push({
			url,
			kind: 'chapter',
			options: { mode: 'full' },
			chapterIndex,
			priority: false
		});
		this.drain();
	}

	/**
	 * Drops articles from the queue and aborts their in-flight run.
	 *
	 * Called before deleting rows: a queued run would recreate the article from
	 * scratch, and a running one would write the row (raw body, analysis,
	 * title, category, card) right after the delete, so the card would come
	 * back on the next list repaint. The runner checks the cancellation mark
	 * before every persistence point and stops without writing.
	 */
	forget(urls: string | string[]): void {
		const targets = new Set(
			(Array.isArray(urls) ? urls : [urls]).map((url) => this.canonical(url))
		);
		if (targets.size === 0) return;

		this.queue = this.queue.filter((entry) => !targets.has(entry.url));
		for (const url of targets) {
			cancelRun(url);
		}
	}

	/**
	 * One canonical form of the url for every queue entry and store key.
	 *
	 * Only YouTube urls are rewritten (the helper leaves everything else
	 * untouched, raw ids included): a video captured as `watch?v=X&pp=...`
	 * and opened as `watch?v=X` must resolve to the same article.
	 */
	private canonical(url: string): string {
		return normalizeYouTubeUrl(url);
	}

	/**
	 * Mirrors the step and the progress of the active run into `active`, so a
	 * consumer (a status line, a toast) can read the state of the queue
	 * without reaching into the article store.
	 */
	private syncActive(): void {
		const active = this.active;
		if (!active) return;

		// Only mirror the store when it still describes the article being
		// processed: a background run must not inherit another article's
		// step or progress.
		if (!articleState.isCurrent(active.url)) return;

		const article = articleState.currentArticle;
		if (active.kind === 'chapters' || active.kind === 'chapter') {
			const run = article.chapterRun;
			active.step = active.kind === 'chapters' ? 'chapters' : 'chapter';
			active.done = run?.done ?? active.done;
			active.total = run?.total ?? active.total;
			loadingStore.update(`runner:${active.url}`, {
				message: active.step,
				progress: run ? { done: run.done, total: run.total } : null
			});
			return;
		}

		const progress = article.progress;
		active.step = article.step;
		active.done = progress?.done ?? active.done;
		active.total = progress?.total ?? active.total;

		// Mirror the same step/progress into the loading registry so the
		// floating status (and the future loading bar) follows the run.
		loadingStore.update(`runner:${active.url}`, {
			message: article.step,
			progress: progress ? { done: progress.done, total: progress.total } : null
		});
	}

	/** Runs the queue, one article at a time. */
	private async drain(): Promise<void> {
		if (this.draining) return;
		this.draining = true;

		let processed = false;
		try {
			while (this.queue.length > 0) {
				const entry = this.queue.shift();
				if (!entry) break;
				processed = true;

				const isChapterEntry = entry.kind === 'chapters' || entry.kind === 'chapter';
				this.active = {
					url: entry.url,
					kind: entry.kind,
					mode: entry.options.mode ?? 'full',
					step: null,
					done: 0,
					total: 0
				};
				loadingStore.start(`runner:${entry.url}`, {
					source: 'frontend',
					module: 'runner',
					label: entry.url,
					message:
						entry.kind === 'analysis'
							? 'analysis'
							: entry.kind === 'chapters'
								? 'chapters'
								: entry.kind === 'chapter'
									? 'chapter'
									: 'pipeline'
				});

				// Start of a full process for the article on screen: the view
				// goes back to loading so the topbar sweep re-fires at the end.
				if (!isChapterEntry && articleState.isCurrent(entry.url)) {
					viewState.loading = true;
					viewState.loaded = false;
				}

				try {
					await this.runEntry(entry);
					loadingStore.finish(`runner:${entry.url}`);
					if (!isChapterEntry) {
						// End of a full process: `loading` is cleared even when the
						// user navigated away mid-run, so a finished queue can never
						// leave the view stuck behind the paste guard. The topbar
						// sweep only fires when a `full`-mode process ends for the
						// article on screen (metadata captures never sweep).
						viewState.loading = false;
						if (articleState.isCurrent(entry.url) && entry.options.mode === 'full') {
							articleState.setStatus('done');
							articleState.setStep(null);
							viewState.loaded = true;
							// Auto speech: read the final summary out loud once
							// nothing else is queued, so the voice never talks
							// over the next article's analysis in the same batch.
							if (this.queue.length === 0) {
								void this.speakSummary(entry.url);
							}
						}
					}
				} catch (error) {
					if (!isChapterEntry) {
						viewState.loading = false;
					}
					// A deleted article is not a failed run: it was aborted before
					// writing, so there is nothing to log and no row to flag.
					if (isRunCancelledError(error)) {
						loadingStore.remove(`runner:${entry.url}`);
						continue;
					}
					loadingStore.fail(
						`runner:${entry.url}`,
						error instanceof Error ? error.message : String(error)
					);
					// Reported (and logged) instead of console-only: a background
					// run's failure must reach the error center even when no
					// article is on screen to inherit the error status.
					errorStore.report(error, {
						feature: 'runner',
						userMessage:
							entry.kind === 'chapters'
								? 'Chapter analysis failed'
								: entry.kind === 'chapter'
									? 'Chapter summary failed'
									: 'Article processing failed',
						context: { url: entry.url }
					});
					if (!isChapterEntry && articleState.isCurrent(entry.url)) {
						articleState.setStatus('error', error instanceof Error ? error.message : String(error));
					}
				} finally {
					this.active = null;
					// The mark only has to outlive the run it aborts: a later
					// capture of the same url is a new run.
					resumeRun(entry.url);
				}
			}
		} finally {
			this.draining = false;
		}

		// The batch is over. Runs only mark the lists stale, they never refetch
		// them, so without this the cards on screen would keep the rows (and the
		// thumbnails) they had when the batch started. Skipped when a queue
		// started meanwhile: that drain repaints at its own end.
		if (processed && this.queue.length === 0 && this.active === null) {
			// Subscribers run before the repaint: a write they perform (e.g. the
			// profile rank of the just-captured videos) must be visible to the
			// re-query below.
			await this.fireDrainSubscribers();
			try {
				const { articleCacheStore } = await import('@/stores/articleCacheStore.svelte');
				await articleCacheStore.refreshAfterRuns();
			} catch (error) {
				// The lists stay stale until the next refresh: warn level.
				errorStore.report(error, {
					feature: 'db',
					userMessage: 'Failed to refresh the article lists after a run',
					level: 'warn'
				});
			}
		}
	}

	private async runEntry(entry: QueueEntry): Promise<void> {
		if (entry.kind === 'analysis') {
			const { rerunArticleAnalysis } = await import('@/runners/articleRunner');
			await rerunArticleAnalysis(entry.url, { windowLevel: entry.windowLevel });
			return;
		}
		if (entry.kind === 'chapters') {
			const { runChaptersAnalysis } = await import('@/runners/chapterRunner');
			await runChaptersAnalysis(entry.url);
			return;
		}
		if (entry.kind === 'chapter') {
			const { runSingleChapterSummary } = await import('@/runners/chapterRunner');
			await runSingleChapterSummary(entry.url, entry.chapterIndex ?? 0);
			return;
		}

		// Only the article on screen mirrors the pipeline steps; a background
		// run must not pollute the state of a different open article.
		if (articleState.isCurrent(entry.url)) {
			articleState.setStep('source');
		}
		try {
			await runArticle(entry.url, entry.options);
		} finally {
			// A cancelled article was deleted: there is no row to repaint and
			// no card to refresh.
			if (!isRunCancelled(entry.url)) {
				// Even a failed run persists the article row (e.g. a YouTube
				// video without captions is saved with its profile and thumbnail
				// before the analysis error): the cache is invalidated and the
				// card is repainted so the saved metadata is visible regardless.
				const { articleCacheStore } = await import('@/stores/articleCacheStore.svelte');
				articleCacheStore.invalidate();

				// Only the article on screen needs the repaint: a background
				// run's card is repainted by the batch-end refresh, so reading
				// its row here would be one DB round trip per queued video.
				if (articleState.isCurrent(entry.url)) {
					const refreshed = await getArticleByUrl(entry.url);
					if (refreshed) {
						this.paintArticle(refreshed);
					}
				}
			}
		}
	}

	/**
	 * Speaks the final summary of an article when auto speech is on.
	 *
	 * Fire-and-forget: an article without a summary simply stays silent, so a
	 * TTS problem must never bubble up into the queue.
	 */
	private async speakSummary(url: string): Promise<void> {
		if (!viewState.autoSpeechEnabled) return;
		try {
			// Warm the audio context up front, the way the `S` hotkey and the
			// clipboard path do: playback is started from an effect with no
			// user gesture behind it, so a suspended context would leave the
			// auto-read silent while the video is already ducked.
			void ensureAudioContext();
			const { generateTTSfromArticleURL } = await import('@/lib/utils/tts');
			await generateTTSfromArticleURL(url);
		} catch {
			// No summary persisted for this url (or the TTS backend refused
			// it): nothing to read, not a pipeline error.
		}
	}

	/** Paints the metadata of a cached article into the store. */
	private paintArticle(article: ArticleRecord): void {
		articleState.setTitle(article.title);
		// `thumbnail` is the raw media filename; `thumbnailSrc` is what
		// `getArticleByUrl` resolved for rendering (dev `/@fs`, prod asset src).
		articleState.setThumbnail(article.thumbnail, article.thumbnailSrc ?? null);
		const pictureSrc =
			typeof article.profilePictureSrc === 'string' ? article.profilePictureSrc : null;
		const profile = typeof article.profile === 'string' ? article.profile : null;
		articleState.setProfile(profile, pictureSrc);
		articleState.setChapters(article.chapters ?? []);
	}

	/**
	 * Open-time equivalent of the pipeline's profile fallback.
	 *
	 * An already-analysed (or failed) article skips the pipeline, so its
	 * category step never runs again. If it has no categories, copy the ones
	 * linked to its profile (channel or domain), which is what lets a plain
	 * open show the fallback.
	 */
	private async applyProfileCategoriesIfEmpty(
		url: string,
		article: ArticleRecord | null
	): Promise<void> {
		if (!article) return;

		const profileId = typeof article.profile === 'string' ? article.profile : null;
		const { categoryIds, applied } = await inheritProfileCategoriesIfEmpty(url, profileId);
		if (applied && articleState.isCurrent(url)) {
			articleState.setCategories(categoryIds);
		}
	}

	/**
	 * Open-time equivalent of the pipeline's category step for an article that
	 * is already analysed: profile ids first, then the embedding classifier,
	 * persisted as a union.
	 *
	 * A classifier failure leaves the profile ids in place and is only logged:
	 * opening an article must never fail on it.
	 */
	private async categoriseAnalysedArticle(
		url: string,
		article: ArticleRecord | null,
		analysis: { summary?: string | null; windows: ArticleWindow[] }
	): Promise<void> {
		if (!article) return;

		// Same gate as the pipeline: an article that already has categories is
		// never re-classified on open.
		const existing = await getArticleCategories(url).catch(() => [] as string[]);
		if (existing.length > 0) return;

		const profileId = typeof article.profile === 'string' ? article.profile : null;
		try {
			const { categoryIds } = await resolveArticleCategories({
				url,
				title: article.title,
				summary: analysis.summary ?? '',
				windows: analysis.windows,
				profileId
			});
			if (categoryIds.length > 0 && articleState.isCurrent(url)) {
				articleState.setCategories(categoryIds);
			}
		} catch (error) {
			// The profile ids may already be persisted: repaint them so the
			// pills stay truthful, and report (the open itself never fails).
			/* 			errorStore.report(error, {
				feature: 'inference',
				userMessage: 'Category classification failed — the article kept its profile categories',
				context: { url }
			}); */
			const persisted = await getArticleCategories(url).catch(() => [] as string[]);
			if (persisted.length > 0 && articleState.isCurrent(url)) {
				articleState.setCategories(persisted);
			}
		}
	}

	private paintAnalysis(
		windows: ArticleWindow[],
		summary: string,
		entities: AnalysisEntity[],
		divisor: number | null
	): void {
		articleState.setAnalysis({ windows, summary, divisor, entities });
	}
}

export const articleManager = new ArticleManager();
