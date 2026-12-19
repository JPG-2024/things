<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { fade } from 'svelte/transition';
	import { articleState } from '@/stores/articleStore.svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import ArticleThumbnail from '@/components/ArticleItem/ArticleThumbnail.svelte';
	import RevealText from '@/components/RevealText.svelte';
	import ArticleCategoryEditor from '@/components/ArticleCategoryEditor.svelte';
	import ArticleToolbar from '@/components/ArticleToolbar.svelte';
	import AppTopbar from '@/components/layout/AppTopbar.svelte';
	import PageToolbar from '@/components/layout/PageToolbar.svelte';
	import TopbarBack from '@/components/layout/TopbarBack.svelte';
	import AnalysisPanel from '@/components/AnalysisPanel.svelte';
	import ArticleEntities from '@/components/ArticleEntities.svelte';
	import ProfileThumb from '@/components/ProfileThumb.svelte';
	import MarkdownModal from './MarkdownModal.svelte';
	import MarkdownRenderer from './MarkdownRenderer.svelte';
	import { readRawContent } from '@/lib/utils/rawContent';
	import { isYouTubeUrl } from '@/lib/utils/youtube';
	import { openProfile } from '@/lib/utils/url';
	import { navigateBack } from '@/stores/navigationHistory.svelte';
	import { downloadFavicon, faviconSrcForDomain } from '@/lib/urlRouter/faviconDownloader';
	import { createHotkey } from '@tanstack/svelte-hotkeys';

	const article = $derived(articleState.currentArticle);
	const isYouTube = $derived(isYouTubeUrl(article.url));
	const entities = $derived(article.analysis?.entities ?? []);

	/**
	 * Domain thumb for the top title row. Moved out of the removed Topbar: the
	 * Google favicon URL paints immediately, then the locally downloaded one
	 * replaces it. Raw articles have no domain, so they show a placeholder.
	 */
	let faviconSrc = $state<string | null>(null);

	$effect(() => {
		const domain = viewState.domainUrl;
		if (!domain || viewState.isRawMode) {
			faviconSrc = null;
			return;
		}

		faviconSrc = faviconSrcForDomain(domain);
		void downloadFavicon(domain).then((result) => {
			// A slower download for a previously open domain must not repaint
			// the thumb after the article (and its domain) changed.
			if (viewState.domainUrl === domain && result) faviconSrc = result.src;
		});
	});

	/**
	 * The article title, gated on `status === 'done'` — the uniform "the
	 * loader finished" signal for both a fresh run (set where `loaded` rises)
	 * and a plain open of a cached article (`loaded` stays false there). It
	 * reveals in sync with its own shine animation.
	 */
	const readyTitle = $derived(article.status === 'done' ? article.title : null);

	/** Resolved src (dev `/@fs`, prod asset src); `thumbnail` alone is a raw media filename. */
	const thumbnailSrc = $derived(article.thumbnailSrc);

	// Svelte only plays a *local* intro (`transition:`/`in:`) when the enclosing
	// {#if} block effect has already executed at least once — `REACTION_RAN` is
	// set after the block's fn returns, so a branch created during that first
	// run (the element present at initial render) is skipped silently. `hasMedia`
	// is already true on the first render for cached articles: `urlRouter`
	// writes `articleState.begin(url)` synchronously before `goto()` runs.
	// Flip the flag one tick after mount so `{#if hasMedia}` re-runs and the
	// media column — and its fly-in — are always created by a later run.
	let mediaIntroReady = $state(false);
	onMount(() => {
		mediaIntroReady = true;
	});

	/**
	 * Whether the left cell has something to render. Without it the media
	 * track would sit empty, so the title column takes both columns.
	 */
	const hasMedia = $derived(mediaIntroReady && Boolean(thumbnailSrc));

	// The body is loaded with the article for the inline content section, except
	// for YouTube articles which only read it on demand from the full-content modal.
	let rawContent = $state<string | null>(null);
	let contentLoading = $state(false);
	let showFullContentModal = $state(false);
	/** Url the current body (or the in-flight read) belongs to. */
	let contentUrl = $state<string | null>(null);

	/** Bumped to discard a read that resolves after a close or a navigation. */
	let contentRequestId = 0;

	/**
	 * Reads the body of the article on demand, straight from its saved file
	 * (`raw_content/<sha256(url)>.txt`). It is never kept in the store.
	 */
	async function loadContent(): Promise<void> {
		const url = article.url;
		if (!url || contentLoading) return;
		if (rawContent !== null && contentUrl === url) return;

		const requestId = ++contentRequestId;
		contentUrl = url;
		contentLoading = true;
		const content = await readRawContent(url);

		if (requestId !== contentRequestId) return;
		rawContent = content;
		contentLoading = false;
	}

	function openFullContent(): void {
		if (!article.url) return;
		showFullContentModal = true;
		void loadContent();
	}

	function closeFullContent(): void {
		showFullContentModal = false;
	}

	function resetContent(): void {
		contentRequestId += 1;
		rawContent = null;
		contentUrl = null;
		contentLoading = false;
	}

	// The route reuses this component between articles, so an open modal (or
	// an in-flight read) must never follow the article into the next page.
	// The inline content section loads the body as soon as the article opens.
	$effect(() => {
		const url = article.url;
		untrack(() => {
			if (contentUrl !== null && contentUrl !== url) {
				closeFullContent();
				resetContent();
			}
			if (url && !isYouTube) void loadContent();
		});
	});

	createHotkey('F', openFullContent, () => ({
		enabled: !!article.url && !showFullContentModal,
		ignoreInputs: true,
		stopPropagation: true,
		preventDefault: true
	}));

	function goToProfile() {
		if (!article.profile) return;
		void openProfile(article.profile);
	}
</script>

<AppTopbar layout="single">
	{#snippet left()}
		<TopbarBack onBack={() => void navigateBack()} />
		<span class="title-thumb">
			<!-- Remote favicon passes straight through ProfileThumb's src check;
			     raw articles have no domain, so they get its ClipboardType badge. -->
			<ProfileThumb src={faviconSrc} size={30} shape="rounded" decorative fallback="badge" />
		</span>
		<div class="article-title">
			<RevealText text={readyTitle} reveal={viewState.loaded} fontSize="1rem" dot />
		</div>
	{/snippet}
</AppTopbar>

<PageToolbar>
	{#snippet left()}
		{#if article.profilePictureSrc || article.profile}
			<div class="article-profile">
				<button
					type="button"
					class="profile-link"
					onclick={goToProfile}
					aria-label={article.profile ? `View ${article.profile}` : 'View profile'}
				>
					{#if article.profilePictureSrc}
						<ProfileThumb
							src={article.profilePictureSrc}
							alt={article.profile ?? ''}
							size={32}
							decorative
							profileId={article.profile ?? null}
						/>
					{/if}
					{#if article.profile}
						<span class="profile-name">{article.profile}</span>
					{/if}
				</button>
			</div>
		{/if}
	{/snippet}
	{#snippet right()}
		<ArticleToolbar onOpenFullContent={openFullContent} />
	{/snippet}
</PageToolbar>

<div class="article-layout page-content" class:with-media={hasMedia}>
	{#if hasMedia}
		<div class="media-col" transition:fade={{ duration: 200 }}>
			<ArticleThumbnail
				src={thumbnailSrc}
				url={article.url}
				width={380}
				height={210}
				fallbackText={article.title?.slice(0, 80) ?? ''}
				tooltip={article.title}
				showPlayAlways
				preferYouTubeQuality="high"
			/>
		</div>
	{/if}

	{#if (article.url && article.status !== 'running') || entities.length > 0}
		<div class="article-side">
			{#if article.url && article.status !== 'running'}
				<div class="category-col">
					<ArticleCategoryEditor articleUrl={article.url} value={article.categories} />
				</div>
			{/if}

			{#if entities.length > 0}
				<div class="entities-col">
					<ArticleEntities {entities} />
				</div>
			{/if}
		</div>
	{/if}

	{#if article.status === 'error' && article.error}
		<div class="error-notice" role="alert">
			<span class="error-message">{article.error}</span>
			<span class="error-hint">Click the refresh icon to retry.</span>
		</div>
	{/if}

	<div class="article-analysis">
		<AnalysisPanel />
	</div>

	{#if !isYouTube}
		<div class="article-content">
			{#if rawContent}
				<MarkdownRenderer content={rawContent} translatable />
			{:else if contentLoading}
				<p class="article-content-empty">Loading content...</p>
			{:else}
				<p class="article-content-empty">No content available for this article.</p>
			{/if}
		</div>
	{/if}
</div>

<MarkdownModal
	show={showFullContentModal}
	content={rawContent}
	loading={contentLoading}
	title={article.title}
	onClose={closeFullContent}
	emptyMessage="No content available for this article."
/>

<style>
	.article-layout {
		width: 100%;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		column-gap: 1.5rem;
		row-gap: 1rem;
		align-items: start;
	}

	/* The track follows the thumbnail's explicit size (with its YouTube play
	 * affordance) instead of pinning a width here. */
	.media-col {
		grid-column: 1;
		width: fit-content;
		max-width: 100%;
		min-width: 0;
	}

	.article-side {
		grid-column: 1 / -1;
		min-width: 0;
		display: flex;
		flex-direction: column;
		gap: 0.75rem;
	}

	/* Beside the thumbnail the side column is capped to its height and scrolls;
	 * the analysis section then stays directly under the thumbnail row. */
	.article-layout.with-media .article-side {
		grid-column: 2;
		max-height: 210px;
		overflow-y: auto;
		padding-right: 0.25rem;
	}

	.category-col,
	.entities-col {
		min-width: 0;
	}

	.article-analysis,
	.article-content {
		grid-column: 1 / -1;
	}

	.article-content {
		padding: 2rem;

		border-radius: var(--radius-md);
	}

	.title-thumb {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex-shrink: 0;
		width: 30px;
		height: 30px;
	}

	.article-title {
		display: flex;
		align-items: center;
		flex: 1 1 auto;
		min-width: 0;
		min-height: 1.5rem;
	}

	/* Why the article is empty after a failed run: the stored error message
	 * plus the one action that retries it (the refresh icon above). */
	.error-notice {
		grid-column: 1 / -1;
		width: 100%;
		display: flex;
		flex-direction: column;
		gap: 0.25rem;
		padding: 0.75rem 1rem;
		border-radius: var(--radius-sm);
		background-color: var(--hover-bg);
		font-size: 0.85rem;
		line-height: 1.3;
	}

	.error-message {
		color: var(--gray-100);
		word-break: break-word;
	}

	.error-hint {
		color: var(--gray-100);
		opacity: 0.7;
	}

	.article-profile {
		display: flex;
		align-items: center;
		flex: 0 1 auto;
		min-width: 0;
	}

	/* Single click target for the whole profile row: `ProfileThumb` is rendered
	 * without its own `onclick`, so it stays a plain <img> and no button nests
	 * inside this one. */
	.profile-link {
		all: unset;
		display: inline-flex;
		align-items: center;
		gap: 0.75rem;
		min-width: 0;
		max-width: 100%;
		cursor: pointer;
	}

	.profile-name {
		overflow: hidden;
		min-width: 0;
		font-size: 0.85rem;
		line-height: 1.1;
		font-weight: bold;
		color: var(--gray-100);
		white-space: nowrap;
		text-overflow: ellipsis;
		transition: color 0.1s;
	}

	.profile-link:hover .profile-name {
		color: var(--primary-color);
	}

	.article-analysis {
		width: 100%;
	}

	.article-content {
		width: 100%;
		padding-top: 1rem;
	}

	.article-content-empty {
		color: var(--text-color-muted, #999);
		font-style: italic;
	}

	@media (max-width: 760px) {
		.article-layout {
			grid-template-columns: minmax(0, 1fr);
		}

		.media-col {
			grid-column: 1;
			width: fit-content;
			max-width: 100%;
		}

		.article-layout.with-media .article-side {
			grid-column: 1;
			max-height: none;
			overflow: visible;
			padding-right: 0;
		}
	}
</style>
