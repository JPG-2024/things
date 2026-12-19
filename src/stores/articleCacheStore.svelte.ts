import {
	getArticlesByCategories,
	getArticlesWithoutProfile,
	getCategoriesWithArticlesPage,
	getProfiles,
	invalidateProfilesCache,
	setArticleFavorite,
	setProfileFavorite,
	type ArticleRecord,
	type ArticleProfile,
	type CategoryWithArticles
} from '@/stores/webStore';
import { PaginationResource } from '@/stores/paginationResource.svelte';
import { SvelteMap } from 'svelte/reactivity';
import { CATEGORY_STACK_THUMB_COUNT, TAB_PAGE_CONFIG, type CardLayout } from '@/constants';
import { articleCapacity } from '@/lib/utils/cardLayout';
import { viewState } from '@/stores/viewStore.svelte';

const PROFILES_PAGE_SIZE = TAB_PAGE_CONFIG.profiles.pageSize;
const DOMAINS_PAGE_SIZE = TAB_PAGE_CONFIG.domains.pageSize;
const ARTICLES_PAGE_SIZE = TAB_PAGE_CONFIG.articles.pageSize;
const CATEGORIES_PAGE_SIZE = TAB_PAGE_CONFIG.categories.pageSize;

function sortedIds(ids?: string[]): string[] | null {
	return ids ? [...ids].sort() : null;
}

type ProfilesParams = {
	categoryIds?: string[];
	/**
	 * Card layout bound to this fetch. Carried in the signature so changing
	 * the layout settles a refetch through the existing resource machinery.
	 */
	card: CardLayout;
};

type ArticlesParams = {
	categoryIds?: string[];
	excludeCategoryIds?: string[];
	onlyWithoutProfile?: boolean;
	profileId?: string;
	profileIds?: string[];
	domainIds?: string[];
	dateFrom?: string;
	/** `true` restricts the list to pasted raw-text articles (the Raw tab). */
	onlyRawText?: boolean;
	/** `true` = only favorites (Shift+F toggle); absent = every article. */
	favorite?: true;
};

type CategoryArticlesParams = {
	categoryId: string;
	/** Pins the category list to starred articles (Shift+F toggle). */
	favorite?: true;
};

type CategoryPageEntry = {
	categoryName: string;
	articles: ArticleRecord[];
};

function buildArticlesSignature(params: ArticlesParams): string {
	return JSON.stringify({
		categoryIds: sortedIds(params.categoryIds),
		excludeCategoryIds: sortedIds(params.excludeCategoryIds),
		onlyWithoutProfile: params.onlyWithoutProfile ?? null,
		profileId: params.profileId ?? null,
		profileIds: sortedIds(params.profileIds),
		domainIds: sortedIds(params.domainIds),
		dateFrom: params.dateFrom ?? null,
		onlyRawText: params.onlyRawText ?? null,
		favorite: params.favorite ?? null
	});
}

async function fetchArticlesPage(
	params: ArticlesParams,
	offset: number,
	limit: number
): Promise<{ items: ArticleRecord[]; total: number }> {
	const result = await getArticlesWithoutProfile({
		categoryIds: params.categoryIds,
		excludeCategoryIds: params.excludeCategoryIds,
		offset,
		limit,
		onlyWithoutProfile: params.onlyWithoutProfile,
		profileId: params.profileId,
		profileIds: params.profileIds,
		domainIds: params.domainIds,
		dateFrom: params.dateFrom,
		onlyRawText: params.onlyRawText,
		favorite: params.favorite
	});

	return { items: result.articles, total: result.total };
}

class ArticleCacheStore {
	private readonly profiles = new PaginationResource<ArticleProfile, ProfilesParams>(
		PROFILES_PAGE_SIZE,
		(params) =>
			JSON.stringify({
				categoryIds: sortedIds(params.categoryIds),
				card: params.card,
				kind: 'profile'
			}),
		async (params, offset, limit) => {
			const items = await getProfiles({
				categoryIds: params.categoryIds,
				offset,
				limit,
				includeArticles: true,
				articleCount: articleCapacity(params.card.columns, params.card.rows),
				kind: 'profile'
			});

			return { items };
		}
	);

	private readonly domains = new PaginationResource<ArticleProfile, ProfilesParams>(
		DOMAINS_PAGE_SIZE,
		(params) =>
			JSON.stringify({
				categoryIds: sortedIds(params.categoryIds),
				card: params.card,
				kind: 'domain'
			}),
		async (params, offset, limit) => {
			const items = await getProfiles({
				categoryIds: params.categoryIds,
				offset,
				limit,
				includeArticles: true,
				articleCount: articleCapacity(params.card.columns, params.card.rows),
				kind: 'domain'
			});

			return { items };
		}
	);

	private readonly articles = new PaginationResource<ArticleRecord, ArticlesParams>(
		ARTICLES_PAGE_SIZE,
		buildArticlesSignature,
		fetchArticlesPage
	);

	/**
	 * Music tab: the same facet machinery pinned to the "music" category, in
	 * its own resource so browsing it never evicts the articles pages (and
	 * vice versa). The category id rides on every fetch, so the shared list
	 * query answers the article↔category link.
	 */
	private readonly music = new PaginationResource<ArticleRecord, ArticlesParams>(
		ARTICLES_PAGE_SIZE,
		buildArticlesSignature,
		fetchArticlesPage
	);

	/**
	 * Raw tab: pasted raw-text articles (`url LIKE 'raw-%'`), in its own
	 * resource so paging the pastes never evicts the articles list (and vice
	 * versa). Same facet machinery, pinned to `onlyRawText: true`.
	 */
	private readonly raw = new PaginationResource<ArticleRecord, ArticlesParams>(
		ARTICLES_PAGE_SIZE,
		buildArticlesSignature,
		fetchArticlesPage
	);

	private readonly categoryArticlesResource = new PaginationResource<
		ArticleRecord,
		CategoryArticlesParams
	>(
		ARTICLES_PAGE_SIZE,
		(params) =>
			JSON.stringify({ categoryId: params.categoryId, favorite: params.favorite ?? null }),
		async (params, offset, limit) => {
			const result = await getArticlesWithoutProfile({
				categoryIds: [params.categoryId],
				offset,
				limit,
				onlyWithoutProfile: false,
				favorite: params.favorite
			});

			return { items: result.articles, total: result.total };
		}
	);

	// Per-profile article lists, cached independently of the shared `articles`
	// resource so a profile visit never evicts/overwrites the ArticlesTab page
	// (visiting a profile used to change the shared signature, forcing the tab
	// to hard-refetch on return: the grid emptied and the masonry remeasured
	// everything). Keyed by normalized profile id so page.params and the
	// scrapStore's normalized handle land on the same entry.
	private readonly profileArticlesResources = new SvelteMap<
		string,
		PaginationResource<ArticleRecord, ArticlesParams>
	>();

	private profileResourceKey(profileId: string): string {
		return profileId.trim().toLowerCase();
	}

	private getOrCreateProfileResource(
		profileId: string
	): PaginationResource<ArticleRecord, ArticlesParams> {
		const key = this.profileResourceKey(profileId);
		let resource = this.profileArticlesResources.get(key);

		console.log(resource);
		if (!resource) {
			resource = new PaginationResource<ArticleRecord, ArticlesParams>(
				ARTICLES_PAGE_SIZE,
				buildArticlesSignature,
				fetchArticlesPage
			);
			this.profileArticlesResources.set(key, resource);
		}
		return resource;
	}

	private profileResource(
		profileId: string
	): PaginationResource<ArticleRecord, ArticlesParams> | undefined {
		return this.profileArticlesResources.get(this.profileResourceKey(profileId));
	}

	// Category catalog paging (CategoriesTab wheel). The wheel paginates cards,
	// not the articles inside a card: each page carries a bounded number of
	// categories, each with a fixed number of embedded articles. Ordering and
	// the "has articles" filter live server-side so pages never overlap.
	// Reactive through SvelteMap internals: always mutate in place (set/clear),
	// never reassign this field or readers of the old instance stop tracking.
	private categoryPages = new SvelteMap<string, CategoryPageEntry>();
	private categoryPagesLoading = $state(false);
	private categoryPagesStale = true;
	private categoryPagesSignature: string | null = null;
	private categoryPagesCreatedAtFrom: number | undefined = undefined;
	private categoryPagesCard: CardLayout | undefined = undefined;
	private categoryPagesFetchId = 0;
	private categoryOffset = 0;
	private categoryHasMore = $state(true);

	get profilesWithArticles(): ArticleProfile[] {
		return this.profiles.items;
	}

	get loadingProfiles(): boolean {
		return this.profiles.loading;
	}

	get hasMoreProfiles(): boolean {
		return this.profiles.hasMore;
	}

	get profilesOffset(): number {
		return this.profiles.offset;
	}

	get domainsWithArticles(): ArticleProfile[] {
		return this.domains.items;
	}

	get loadingDomains(): boolean {
		return this.domains.loading;
	}

	get hasMoreDomains(): boolean {
		return this.domains.hasMore;
	}

	get domainsOffset(): number {
		return this.domains.offset;
	}

	get articlesWithoutProfile(): ArticleRecord[] {
		return this.articles.visibleItems;
	}

	get totalArticlesWithoutProfile(): number {
		return this.articles.total;
	}

	get loadingArticles(): boolean {
		return this.articles.loading;
	}

	get hasMoreArticles(): boolean {
		return this.articles.hasMore;
	}

	get articlesOffset(): number {
		return this.articles.offset;
	}

	get musicArticles(): ArticleRecord[] {
		return this.music.visibleItems;
	}

	get loadingMusic(): boolean {
		return this.music.loading;
	}

	get hasMoreMusic(): boolean {
		return this.music.hasMore;
	}

	get rawArticles(): ArticleRecord[] {
		return this.raw.visibleItems;
	}

	get loadingRawArticles(): boolean {
		return this.raw.loading;
	}

	get hasMoreRawArticles(): boolean {
		return this.raw.hasMore;
	}

	get categoriesWithArticles(): CategoryWithArticles[] {
		const pages: CategoryWithArticles[] = [];
		for (const [categoryId, entry] of this.categoryPages) {
			pages.push({
				categoryId,
				categoryName: entry.categoryName,
				articles: entry.articles
			});
		}
		return pages;
	}

	get loadingCategories(): boolean {
		return this.categoryPagesLoading;
	}

	get hasMoreCategories(): boolean {
		return this.categoryHasMore;
	}

	get categoryArticles(): ArticleRecord[] {
		return this.categoryArticlesResource.visibleItems;
	}

	get loadingCategoryArticles(): boolean {
		return this.categoryArticlesResource.loading;
	}

	get hasMoreCategoryArticles(): boolean {
		return this.categoryArticlesResource.hasMore;
	}

	get categoryArticlesOffset(): number {
		return this.categoryArticlesResource.offset;
	}

	async fetchProfilesWithArticles(options?: {
		force?: boolean;
		loadMore?: boolean;
		categoryIds?: string[];
		card?: CardLayout;
	}) {
		await this.profiles.fetch(
			{ categoryIds: options?.categoryIds, card: options?.card ?? viewState.cardLayout.profiles },
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	async fetchArticlesWithoutProfile(options?: {
		force?: boolean;
		loadMore?: boolean;
		categoryIds?: string[];
		excludeCategoryIds?: string[];
		onlyWithoutProfile?: boolean;
		profileId?: string;
		profileIds?: string[];
		domainIds?: string[];
		dateFrom?: string;
		favorite?: true;
	}) {
		await this.articles.fetch(
			{
				categoryIds: options?.categoryIds,
				excludeCategoryIds: options?.excludeCategoryIds,
				onlyWithoutProfile: options?.onlyWithoutProfile,
				profileId: options?.profileId,
				profileIds: options?.profileIds,
				domainIds: options?.domainIds,
				dateFrom: options?.dateFrom,
				favorite: options?.favorite
			},
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	/**
	 * Fetches the music list — the same facet machinery as the articles list,
	 * pinned to `categoryIds: [categoryId]` (the "music" category), into a
	 * dedicated resource. The category facet is not an option here: it would
	 * fight the pin.
	 */
	async fetchMusic(options?: {
		force?: boolean;
		loadMore?: boolean;
		categoryId: string;
		onlyWithoutProfile?: boolean;
		profileIds?: string[];
		domainIds?: string[];
		dateFrom?: string;
		favorite?: true;
	}) {
		await this.music.fetch(
			{
				categoryIds: options?.categoryId ? [options.categoryId] : undefined,
				onlyWithoutProfile: options?.onlyWithoutProfile,
				profileIds: options?.profileIds,
				domainIds: options?.domainIds,
				dateFrom: options?.dateFrom,
				favorite: options?.favorite
			},
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	async loadMoreMusic(): Promise<void> {
		await this.music.loadMore();
	}

	/**
	 * Fetches the raw-text list — the same facet machinery as the articles
	 * list, pinned to `onlyRawText: true` and to the whole table
	 * (`onlyWithoutProfile: false`: a paste carries the synthetic `raw-text`
	 * profile, so the default profile-less clause would hide every one of
	 * them). Facets stay global: a profile facet empties this tab because no
	 * paste belongs to a channel.
	 */
	async fetchRawArticles(options?: {
		force?: boolean;
		loadMore?: boolean;
		categoryIds?: string[];
		profileIds?: string[];
		domainIds?: string[];
		dateFrom?: string;
		favorite?: true;
	}) {
		await this.raw.fetch(
			{
				onlyRawText: true,
				onlyWithoutProfile: false,
				categoryIds: options?.categoryIds,
				profileIds: options?.profileIds,
				domainIds: options?.domainIds,
				dateFrom: options?.dateFrom,
				favorite: options?.favorite
			},
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	async loadMoreRawArticles(): Promise<void> {
		await this.raw.loadMore();
	}

	/** Fetches the paginated article list of one profile into its own cache. */
	async fetchProfileArticles(profileId: string, options?: { force?: boolean; favorite?: true }) {
		await this.getOrCreateProfileResource(profileId).fetch(
			{
				profileId,
				favorite: options?.favorite
			},
			{ force: options?.force }
		);
	}

	/** Articles of one profile from its per-profile cache (empty until fetched). */
	profileArticles(profileId: string): ArticleRecord[] {
		return this.profileResource(profileId)?.visibleItems ?? [];
	}

	loadingProfileArticles(profileId: string): boolean {
		return this.profileResource(profileId)?.loading ?? false;
	}

	hasMoreProfileArticles(profileId: string): boolean {
		return this.profileResource(profileId)?.hasMore ?? false;
	}

	async loadMoreProfileArticles(profileId: string): Promise<void> {
		await this.profileResource(profileId)?.loadMore();
	}

	async fetchDomainsWithArticles(options?: {
		force?: boolean;
		loadMore?: boolean;
		categoryIds?: string[];
		card?: CardLayout;
	}) {
		await this.domains.fetch(
			{ categoryIds: options?.categoryIds, card: options?.card ?? viewState.cardLayout.domains },
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	async loadMoreProfiles() {
		await this.profiles.loadMore();
	}

	async loadMoreDomains() {
		await this.domains.loadMore();
	}

	async loadMoreArticles() {
		await this.articles.loadMore();
	}

	async fetchArticlesByCategory(
		categoryId: string,
		options?: { force?: boolean; loadMore?: boolean; favorite?: true }
	) {
		await this.categoryArticlesResource.fetch(
			{ categoryId, favorite: options?.favorite },
			{ force: options?.force, loadMore: options?.loadMore }
		);
	}

	async loadMoreCategoryArticles() {
		await this.categoryArticlesResource.loadMore();
	}

	async fetchCategoriesWithArticles(options?: {
		force?: boolean;
		categoryIds?: string[];
		createdAtFrom?: number;
		card?: CardLayout;
	}) {
		const categoryIds = options?.categoryIds ?? [];
		const card = options?.card ?? viewState.cardLayout.categories;
		const articleCount = Math.max(
			articleCapacity(card.columns, card.rows),
			CATEGORY_STACK_THUMB_COUNT
		);
		const createdAtFrom = options?.createdAtFrom ?? this.categoryPagesCreatedAtFrom;
		const signature = JSON.stringify({
			categoryIds: sortedIds(categoryIds),
			createdAtFrom: createdAtFrom ?? null,
			card
		});

		if (!options?.force && !this.categoryPagesStale && signature === this.categoryPagesSignature) {
			return;
		}

		const fetchId = ++this.categoryPagesFetchId;
		this.categoryPagesLoading = true;
		try {
			if (categoryIds.length > 0) {
				// Explicit category ids: one page per id, no catalog paging.
				const pages = await getArticlesByCategories({
					queries: categoryIds.map((categoryId) => ({
						categoryId,
						offset: 0,
						articleCount
					})),
					createdAtFrom: createdAtFrom ?? null
				});
				if (fetchId !== this.categoryPagesFetchId) return;

				this.categoryPages.clear();
				for (const page of pages) {
					this.categoryPages.set(page.categoryId, {
						categoryName: page.categoryName,
						articles: page.articles
					});
				}
				this.categoryOffset = this.categoryPages.size;
				this.categoryHasMore = false;
			} else {
				const page = await getCategoriesWithArticlesPage({
					offset: 0,
					limit: CATEGORIES_PAGE_SIZE,
					articleCount,
					createdAtFrom: createdAtFrom ?? null
				});
				if (fetchId !== this.categoryPagesFetchId) return;

				// Mutate the map in place: SvelteMap reactivity is per-instance, so
				// reassigning the field would never invalidate readers that tracked
				// the previous instance (cards stayed blank after the first fetch).
				this.categoryPages.clear();
				for (const category of page.categories) {
					this.categoryPages.set(category.categoryId, {
						categoryName: category.categoryName,
						articles: category.articles
					});
				}
				this.categoryOffset = page.categories.length;
				this.categoryHasMore = page.hasMore;
			}

			this.categoryPagesCreatedAtFrom = createdAtFrom;
			this.categoryPagesCard = card;
			this.categoryPagesSignature = signature;
			this.categoryPagesStale = false;
		} catch (error) {
			// Keep last-known-good data and do not touch categoryPagesSignature /
			// categoryPagesStale: stamping either would make the guard at the top
			// of this method short-circuit retries and permanently show stale or
			// empty categories. The next call retries the fetch instead.
			console.error('Failed to fetch categories with articles:', error);
		} finally {
			if (fetchId === this.categoryPagesFetchId) {
				this.categoryPagesLoading = false;
			}
		}
	}

	async loadMoreCategories(): Promise<void> {
		if (!this.categoryHasMore || this.categoryPagesLoading) return;

		const fetchId = ++this.categoryPagesFetchId;
		this.categoryPagesLoading = true;
		try {
			// Continue with the layout the catalog was fetched with so appended
			// pages stay consistent until the next full refetch.
			const card = this.categoryPagesCard ?? viewState.cardLayout.categories;
			const page = await getCategoriesWithArticlesPage({
				offset: this.categoryOffset,
				limit: CATEGORIES_PAGE_SIZE,
				articleCount: articleCapacity(card.columns, card.rows),
				// Keep the initial fetch's cutoff so pages stay consistent.
				createdAtFrom: this.categoryPagesCreatedAtFrom
			});
			if (fetchId !== this.categoryPagesFetchId) return;

			for (const category of page.categories) {
				if (this.categoryPages.has(category.categoryId)) continue;
				this.categoryPages.set(category.categoryId, {
					categoryName: category.categoryName,
					articles: category.articles
				});
			}
			this.categoryOffset += page.categories.length;
			this.categoryHasMore = page.hasMore;
		} catch (error) {
			// Keep categoryOffset / categoryHasMore untouched so a retry picks up
			// at the same offset instead of treating the failure as the end of
			// pagination.
			console.error('Failed to load more categories:', error);
		} finally {
			if (fetchId === this.categoryPagesFetchId) {
				this.categoryPagesLoading = false;
			}
		}
	}

	invalidate() {
		this.profiles.invalidate();
		this.domains.invalidate();
		this.articles.invalidate();
		this.music.invalidate();
		this.raw.invalidate();
		for (const resource of this.profileArticlesResources.values()) {
			resource.invalidate();
		}
		this.categoryPagesStale = true;
		this.categoryArticlesResource.invalidate();
	}

	/**
	 * Repaints every list that already holds data once the run queue drains.
	 *
	 * Runs only mark the lists stale, so nothing on screen would otherwise
	 * refetch the rows (and thumbnails) the runs just wrote. Each loaded
	 * window is re-queried as-is instead of through `fetch({ force })`, which
	 * always starts at page one and would collapse a scrolled list back to a
	 * single page. Lists with nothing loaded stay stale and fetch on demand.
	 */
	async refreshAfterRuns(): Promise<void> {
		await Promise.all([
			this.profiles.refreshLoaded(),
			this.domains.refreshLoaded(),
			this.articles.refreshLoaded(),
			this.music.refreshLoaded(),
			this.raw.refreshLoaded(),
			this.categoryArticlesResource.refreshLoaded(),
			...[...this.profileArticlesResources.values()].map((resource) => resource.refreshLoaded()),
			this.refreshLoadedCategoryPages()
		]);
	}

	/**
	 * Same window refresh for the categories wheel: its cards embed article
	 * thumbnails, so it repaints with the rest. Categories are the pagination
	 * unit here, so the loaded count is the window.
	 */
	private async refreshLoadedCategoryPages(): Promise<void> {
		const loadedCategories = this.categoryOffset;
		if (loadedCategories === 0) {
			this.categoryPagesStale = true;
			return;
		}

		const card = this.categoryPagesCard ?? viewState.cardLayout.categories;
		// Not claiming the resource (no `fetchId` bump): a background repaint
		// must never strand an in-flight fetch's `categoryPagesLoading` flag.
		const startedFetchId = this.categoryPagesFetchId;
		try {
			const page = await getCategoriesWithArticlesPage({
				offset: 0,
				limit: loadedCategories,
				articleCount: articleCapacity(card.columns, card.rows),
				// Keep the cutoff the loaded window was fetched with.
				createdAtFrom: this.categoryPagesCreatedAtFrom
			});
			if (startedFetchId !== this.categoryPagesFetchId) {
				return;
			}
			// Same safety as the list resources: an empty answer for a non-empty
			// window is a failed query, so the cards on screen are kept.
			if (page.categories.length === 0) {
				return;
			}

			// Mutate the map in place: SvelteMap reactivity is per-instance, so
			// reassigning the field never invalidates readers of the old one.
			this.categoryPages.clear();
			for (const category of page.categories) {
				this.categoryPages.set(category.categoryId, {
					categoryName: category.categoryName,
					articles: category.articles
				});
			}
			this.categoryOffset = page.categories.length;
			this.categoryHasMore = page.hasMore;
			this.categoryPagesStale = false;
		} catch (error) {
			// Keep the last-known-good cards and retry on the next repaint.
			console.error('Failed to refresh category cards:', error);
			this.categoryPagesStale = true;
		}
	}

	invalidateCategories() {
		this.categoryPagesStale = true;
	}

	invalidateProfiles() {
		this.profiles.invalidate();
		this.domains.invalidate();
	}

	invalidateDomains() {
		this.domains.invalidate();
	}

	/**
	 * Re-queries the loaded profile/domain window after an external change
	 * (a delete, a scrape). The window is kept as-is instead of collapsing a
	 * paged list back to page one; nothing loaded is a no-op until the next
	 * fetch.
	 */
	async refreshProfiles(): Promise<void> {
		await this.profiles.refreshLoaded();
	}

	async refreshDomains(): Promise<void> {
		await this.domains.refreshLoaded();
	}

	invalidateCategoryArticles() {
		this.categoryArticlesResource.invalidate();
	}

	invalidateArticles() {
		this.articles.invalidate();
	}

	/**
	 * Drops matching rows from a list resource and keeps its pagination
	 * counters aligned, so the next `loadMore` fetches from the right
	 * `OFFSET` instead of skipping rows the pruned window used to cover.
	 */
	private pruneRows<TParams>(
		resource: PaginationResource<ArticleRecord, TParams>,
		predicate: (article: ArticleRecord) => boolean
	): number {
		const removed = resource.remove(predicate);
		if (removed === 0) return 0;
		resource.total = Math.max(0, resource.total - removed);
		resource.offset = resource.items.length;
		resource.hasMore = resource.offset < resource.total;
		return removed;
	}

	/**
	 * Drops one row from a list resource and keeps its pagination counters
	 * aligned, so the next `loadMore` fetches from the right `OFFSET` — the
	 * only-favorites view queries `favorite: true`, so an unstarred row has to
	 * leave the window entirely instead of hiding behind the display filter.
	 */
	private pruneFavoriteRow<TParams>(
		resource: PaginationResource<ArticleRecord, TParams>,
		url: string
	): void {
		this.pruneRows(resource, (article) => article.url === url);
	}

	/**
	 * Persists a favorite toggle and repaints every loaded list in place, so
	 * the star flips everywhere without a refetch:
	 *
	 * - Everything — including raw search results — is patched in place.
	 * - While the only-favorites view is on (Shift+F), the article lists also
	 *   follow membership: an unfavorite prunes the row and its counters (the
	 *   row would stay hidden while `total` still counted it, skewing the next
	 *   `OFFSET`), and a new star marks them stale (it can only be added from a
	 *   surface the view is not showing, e.g. the reading view), so the next
	 *   visit refetches it.
	 *
	 * Returns whether the change was persisted; failed toggles leave the
	 * caches untouched so the UI can roll back (or simply not repaint).
	 */
	async setArticleFavorite(url: string, favorite: boolean): Promise<boolean> {
		const saved = await setArticleFavorite(url, favorite);
		if (!saved) return false;

		const now = Date.now();
		const patch = (article: ArticleRecord): ArticleRecord =>
			article.url === url ? { ...article, favorite, favoritedAt: favorite ? now : null } : article;

		this.articles.replace((items) => items.map(patch));
		this.music.replace((items) => items.map(patch));
		this.raw.replace((items) => items.map(patch));

		for (const resource of this.profileArticlesResources.values()) {
			resource.replace((items) => items.map(patch));
		}
		this.categoryArticlesResource.replace((items) => items.map(patch));

		// The only-favorites lists query `favorite: true`, so beyond the flag
		// patch they must follow membership itself.
		if (viewState.onlyFavorites) {
			if (favorite) {
				this.articles.invalidate();
				this.music.invalidate();
				this.raw.invalidate();
				this.categoryArticlesResource.invalidate();
				for (const resource of this.profileArticlesResources.values()) {
					resource.invalidate();
				}
			} else {
				this.pruneFavoriteRow(this.articles, url);
				this.pruneFavoriteRow(this.music, url);
				this.pruneFavoriteRow(this.raw, url);
				this.pruneFavoriteRow(this.categoryArticlesResource, url);
				for (const resource of this.profileArticlesResources.values()) {
					this.pruneFavoriteRow(resource, url);
				}
			}
		}

		const mapEmbedded = (profile: ArticleProfile): ArticleProfile =>
			profile.articles ? { ...profile, articles: profile.articles.map(patch) } : profile;
		this.profiles.replace((items) => items.map(mapEmbedded));
		this.domains.replace((items) => items.map(mapEmbedded));

		// Collect first: a SvelteMap must not be mutated while being iterated.
		const patchedPages: Array<[string, CategoryPageEntry]> = [];
		for (const [categoryId, entry] of this.categoryPages) {
			patchedPages.push([categoryId, { ...entry, articles: entry.articles.map(patch) }]);
		}
		for (const [categoryId, entry] of patchedPages) {
			this.categoryPages.set(categoryId, entry);
		}

		// Raw search rows live on viewState, not in a resource.
		if (viewState.rawSearchResults) {
			viewState.rawSearchResults = viewState.rawSearchResults.map((result) =>
				result.article.url === url ? { ...result, article: patch(result.article) } : result
			);
		}

		return true;
	}

	/**
	 * Persists a profile favorite toggle and repaints the loaded profile and
	 * domain lists in place, so the star flips everywhere without a refetch
	 * (mirrors `setArticleFavorite`). The webStore `getProfiles` caches are
	 * invalidated too, so the filters popup never serves a stale flag.
	 *
	 * The lists are ordered favorites-first server-side (favorited_at DESC,
	 * newest toggle on top), so a star also moves its card to the front of
	 * every loaded window — exactly the page the next fetch would return. An
	 * unstar leaves the card in place: its spot inside the non-favorites
	 * order is unknowable without a refetch. A star that lands outside every
	 * loaded window (e.g. from the profile page behind a filter) marks the
	 * resources stale instead, so the next visit pulls the new top.
	 *
	 * Returns whether the change was persisted; a failed toggle leaves the
	 * caches untouched so the UI simply does not repaint.
	 */
	async setProfileFavorite(profileId: string, favorite: boolean): Promise<boolean> {
		const saved = await setProfileFavorite(profileId, favorite);
		if (!saved) return false;

		const now = Date.now();
		const patch = (profile: ArticleProfile): ArticleProfile =>
			profile.id === profileId
				? { ...profile, favorite, favoritedAt: favorite ? now : null }
				: profile;

		let starredInWindow = false;
		const applyPatch = (items: ArticleProfile[]): ArticleProfile[] => {
			const patched = items.map(patch);
			if (!favorite) return patched;

			const index = patched.findIndex((profile) => profile.id === profileId);
			if (index === -1) return patched;

			starredInWindow = true;
			const [card] = patched.splice(index, 1);
			patched.unshift(card);
			return patched;
		};

		this.profiles.replace(applyPatch);
		this.domains.replace(applyPatch);
		if (favorite && !starredInWindow) {
			this.profiles.invalidate();
			this.domains.invalidate();
		}
		invalidateProfilesCache();

		return true;
	}

	removeArticlesByUrls(urls: Set<string>) {
		if (urls.size === 0) return;

		const hasUrl = (article: ArticleRecord) => urls.has(article.url ?? '');

		this.pruneRows(this.articles, hasUrl);
		this.pruneRows(this.music, hasUrl);
		this.pruneRows(this.raw, hasUrl);

		// Prune every cached per-profile list too, keeping each resource's
		// pagination counters consistent so its next loadMore stays aligned.
		for (const resource of this.profileArticlesResources.values()) {
			this.pruneRows(resource, hasUrl);
		}

		this.pruneRows(this.categoryArticlesResource, hasUrl);

		const filterProfileArticles = (items: ArticleProfile[]) =>
			items
				.map((profile) => {
					const originalCount = profile.articles?.length ?? 0;
					const filteredArticles = profile.articles?.filter((article) => !hasUrl(article));
					const removedFromProfile = originalCount - (filteredArticles?.length ?? 0);

					return {
						...profile,
						articles: filteredArticles,
						count:
							typeof profile.count === 'number'
								? Math.max(0, profile.count - removedFromProfile)
								: profile.count
					};
				})
				.filter((profile) => profile.count === undefined || profile.count > 0);

		this.profiles.replace(filterProfileArticles);
		this.domains.replace(filterProfileArticles);

		// Collect pruned entries first, then mutate in place — SvelteMap must
		// not be replaced (its reactivity is per-instance) nor mutated while
		// being iterated.
		// Mirror the server-side catalog filter: a category whose last loaded
		// article was removed drops out of the wheel instead of rendering an
		// empty "No articles" card until the next refetch.
		const pruned: Array<[string, CategoryPageEntry]> = [];
		const emptied: string[] = [];
		for (const [categoryId, entry] of this.categoryPages) {
			const articles = entry.articles.filter((article) => !hasUrl(article));
			if (articles.length === entry.articles.length) continue;
			if (articles.length === 0) {
				emptied.push(categoryId);
				continue;
			}
			pruned.push([categoryId, { ...entry, articles }]);
		}
		for (const categoryId of emptied) {
			this.categoryPages.delete(categoryId);
		}
		for (const [categoryId, entry] of pruned) {
			this.categoryPages.set(categoryId, entry);
		}

		this.profiles.invalidate();
		this.domains.invalidate();
		this.categoryPagesStale = true;
	}

	/**
	 * Drops a deleted profile (and its articles) from every loaded list.
	 *
	 * The Rust delete cascades over the profile's article rows, so without
	 * this the article lists and the profile-grouped stacks keep rendering
	 * rows whose profile no longer exists until some unrelated refetch. Local
	 * pruning only: the database rows are already gone. A domain delete also
	 * removes its channels, so both the article's profile and domain are
	 * matched.
	 */
	removeProfile(profileId: string): void {
		const id = this.profileResourceKey(profileId);
		const matchesEntity = (value: string | null | undefined) =>
			typeof value === 'string' && value.trim().toLowerCase() === id;
		const matchesArticle = (article: ArticleRecord) =>
			matchesEntity(article.profileId) ||
			matchesEntity(article.profile) ||
			matchesEntity(article.domain);

		// Its cached article list is keyed by the same normalized id.
		this.profileArticlesResources.delete(id);

		this.pruneRows(this.articles, matchesArticle);
		this.pruneRows(this.music, matchesArticle);
		this.pruneRows(this.raw, matchesArticle);
		this.pruneRows(this.categoryArticlesResource, matchesArticle);
		for (const resource of this.profileArticlesResources.values()) {
			this.pruneRows(resource, matchesArticle);
		}

		const pruneCards = (items: ArticleProfile[]): ArticleProfile[] =>
			items
				.filter((profile) => !matchesEntity(profile.id) && !matchesEntity(profile.domainId))
				.map((profile) => {
					if (!profile.articles) return profile;
					const articles = profile.articles.filter((article) => !matchesArticle(article));
					const removed = profile.articles.length - articles.length;
					return {
						...profile,
						articles,
						count:
							typeof profile.count === 'number'
								? Math.max(0, profile.count - removed)
								: profile.count
					};
				});

		this.profiles.replace(pruneCards);
		this.domains.replace(pruneCards);

		// Collect first, then mutate in place: a SvelteMap must not be mutated
		// while being iterated, and its reactivity is per-instance.
		const pruned: Array<[string, CategoryPageEntry]> = [];
		const emptied: string[] = [];
		for (const [categoryId, entry] of this.categoryPages) {
			const articles = entry.articles.filter((article) => !matchesArticle(article));
			if (articles.length === entry.articles.length) continue;
			if (articles.length === 0) {
				emptied.push(categoryId);
				continue;
			}
			pruned.push([categoryId, { ...entry, articles }]);
		}
		for (const categoryId of emptied) {
			this.categoryPages.delete(categoryId);
		}
		for (const [categoryId, entry] of pruned) {
			this.categoryPages.set(categoryId, entry);
		}

		// Raw search rows live on viewState, not in a resource.
		if (viewState.rawSearchResults) {
			viewState.rawSearchResults = viewState.rawSearchResults.filter(
				(result) => !matchesArticle(result.article)
			);
		}

		// Rows beyond the loaded window are pruned by the next fetch.
		this.profiles.invalidate();
		this.domains.invalidate();
		this.categoryPagesStale = true;
	}
}

export const articleCacheStore = new ArticleCacheStore();
