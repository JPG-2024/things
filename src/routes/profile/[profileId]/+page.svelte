<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import Icon from '@/components/Icon.svelte';
	import DeleteButton from '@/components/DeleteButton.svelte';
	import LinkIcon from '@/components/LinkIcon.svelte';
	import Modal from '@/components/Modal.svelte';
	import ProfileFavoriteButton from '@/components/ProfileFavoriteButton.svelte';
	import AppTopbar from '@/components/layout/AppTopbar.svelte';
	import PageToolbar from '@/components/layout/PageToolbar.svelte';
	import TopbarIdentity from '@/components/layout/TopbarIdentity.svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import { scaleIn } from '@/lib/utils/itemTransitions';
	import {
		assignCategoriesToProfile,
		deleteProfileById,
		getProfile,
		getProfileCategories,
		invalidateProfilesCache,
		isDomainProfile,
		setProfileSummary,
		type ArticleProfile,
		type ArticleRecord
	} from '@/stores/webStore';
	import CategoryEditor from '@/components/CategoryEditor.svelte';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import Toolbar from '@/components/Toolbar.svelte';
	import { viewState, articleFilters } from '@/stores/viewStore.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { scrapStore } from '@/stores/scrapStore.svelte';
	import { articleManager } from '@/runners/articleManager.svelte';
	import { generateProfileSummary } from '@/lib/utils/inference/profileSummary';
	import {
		addProfileSample,
		EMPTY_SAMPLE_TEXT_ERROR,
		listProfileSamples,
		normalizeSampleText,
		removeProfileSample,
		semanticErrorFeature,
		type ProfileSampleRecord
	} from '@/lib/utils/semanticEmbeddings';
	import { errorStore } from '@/stores/errorStore.svelte';
	import { urlRouter } from '@/lib/urlRouter/urlRouter';
	import { navigateBack, createBackHotkey } from '@/stores/navigationHistory.svelte';

	let profileId = $derived(page.params.profileId);
	let profile = $state<ArticleProfile | null>(null);
	const isDomain = $derived(profile ? isDomainProfile(profile) : false);

	// YouTube rows keep their channel URL; domain rows store `url: null`, so the
	// site is built from the domain id.
	const profileLinkUrl = $derived.by(() => {
		if (!profile) return null;
		if (profile.url) return profile.url;
		return isDomainProfile(profile) ? `https://${profile.id}` : null;
	});

	let loading = $state(true);
	let isDeleting = $state(false);
	let profileCategoryIds = $state<string[]>([]);

	/** Text of the profile row: the stored summary, or the freshly generated one. */
	let summaryText = $state('');
	let summaryLoading = $state(false);
	let summaryError = $state<string | null>(null);

	let profileSampleBusy = $state(false);
	let profileSampleRepaint = $state(0);
	let showProfileSamples = $state(false);
	let profileSamples = $state<ProfileSampleRecord[]>([]);
	let loadingProfileSamples = $state(false);
	let deletingProfileSampleId = $state<number | null>(null);
	let profileSamplesError = $state<string | null>(null);

	async function handleProfileDropText(rawText: string) {
		const normalized = normalizeSampleText(rawText);
		if (!normalized.ok) {
			if (normalized.error === EMPTY_SAMPLE_TEXT_ERROR) return;
			errorStore.report(new Error(normalized.error), {
				feature: 'inference',
				userMessage: 'Failed to add the profile sample',
				context: { profileId }
			});
			return;
		}
		if (profileSampleBusy) return;

		profileSampleBusy = true;
		try {
			const added = await addProfileSample(profileId, normalized.text);
			if (added) profileSampleRepaint += 1;
		} catch (error) {
			errorStore.report(error, {
				feature: semanticErrorFeature(error),
				userMessage: 'Failed to add the profile sample',
				context: { profileId }
			});
		} finally {
			profileSampleBusy = false;
		}
	}

	async function openProfileSamples() {
		showProfileSamples = true;
		loadingProfileSamples = true;
		profileSamplesError = null;
		try {
			profileSamples = await listProfileSamples(profileId);
		} catch (error) {
			profileSamplesError = error instanceof Error ? error.message : 'Failed to load samples';
			errorStore.report(error, {
				feature: semanticErrorFeature(error),
				userMessage: 'Failed to load the profile samples',
				context: { profileId }
			});
		} finally {
			loadingProfileSamples = false;
		}
	}

	async function handleDeleteProfileSample(sample: ProfileSampleRecord) {
		if (deletingProfileSampleId !== null) return;
		deletingProfileSampleId = sample.id;
		profileSamplesError = null;
		try {
			await removeProfileSample(sample.id);
			profileSamples = profileSamples.filter((entry) => entry.id !== sample.id);
		} catch (error) {
			profileSamplesError = error instanceof Error ? error.message : 'Failed to delete sample';
			errorStore.report(error, {
				feature: semanticErrorFeature(error),
				userMessage: 'Failed to delete the profile sample',
				context: { profileId }
			});
		} finally {
			deletingProfileSampleId = null;
		}
	}

	function samplePreview(text: string): string {
		const compact = text.replace(/\s+/g, ' ').trim();
		return compact.length > 500 ? `${compact.slice(0, 500)}…` : compact;
	}

	/**
	 * Regenerates the profile summary from the current article list and
	 * persists it on the profile row. Called after every fetch-more-videos
	 * run, which doubles as the retry path of a failed generation.
	 */
	async function regenerateSummary() {
		if (summaryLoading || !profileId) return;
		summaryLoading = true;
		summaryError = null;
		try {
			// Drain subscribers run BEFORE `refreshAfterRuns` repaints the list
			// caches, so the queue may have drained while this cache still holds
			// the pre-batch rows: force a re-query with the mode the page uses.
			await articleCacheStore.fetchProfileArticles(profileId, {
				force: true,
				favorite: viewState.onlyFavorites ? true : undefined
			});
			const text = await generateProfileSummary(articleCacheStore.profileArticles(profileId));
			summaryText = text;
			profile = profile ? { ...profile, summary: text } : profile;
			// A failed save is reported by the store; the visible text stands.
			void setProfileSummary(profileId, text);
		} catch (error) {
			summaryError = error instanceof Error ? error.message : 'Failed to generate summary';
		} finally {
			summaryLoading = false;
		}
	}

	// ArrowLeft returns to the route this profile was opened from.
	createBackHotkey();

	onMount(async () => {
		loading = true;
		try {
			profile = await getProfile(profileId);
			summaryText = profile?.summary ?? '';
			if (profile) {
				profileCategoryIds = await getProfileCategories(profileId);
			}
		} catch (error) {
			console.error('Failed to load profile categories', error);
		} finally {
			loading = false;
		}
	});

	/**
	 * Optimistic pills first, then persist. On failure the stored links are
	 * re-read so the row never keeps pills the database rejected.
	 */
	async function handleCategoriesChange(nextIds: string[]) {
		profileCategoryIds = nextIds;
		try {
			await assignCategoriesToProfile({ profileId, categoryIds: nextIds });
			invalidateProfilesCache();
			articleCacheStore.invalidateProfiles();
		} catch (error) {
			console.error('Failed to assign categories to profile', profileId, error);
			try {
				profileCategoryIds = await getProfileCategories(profileId);
			} catch {
				// Keep the optimistic pills; the assignment already failed above.
			}
		}
	}

	$effect(() => {
		// `page` is a global store: while navigating away, params can flip to
		// undefined before this page unmounts, which would launch a fetch with
		// a broken profileId. Feeds the per-profile cache so the ArticlesTab's
		// shared list is untouched and its return navigation stays instant.
		if (!profileId) return;
		void articleCacheStore.fetchProfileArticles(profileId, {
			// Read here (not inside the store) so the effect re-runs on toggle.
			favorite: viewState.onlyFavorites ? true : undefined
		});
	});

	function handleBack() {
		void navigateBack();
	}

	async function handleDeleteProfile() {
		if (isDeleting) return;
		isDeleting = true;
		try {
			const result = await deleteProfileById(profileId);
			if (result.success) {
				articleFilters.removeById(profileId);
				articleCacheStore.removeProfile(profileId);
				void navigateBack();
			}
		} finally {
			isDeleting = false;
		}
	}

	async function handleNavigateToArticle(article: ArticleRecord) {
		if (!article.url) return;
		viewState.currentProfileId = profileId;
		if (article.url.startsWith('raw-')) {
			goto(`/raw/${article.url}`);
			await urlRouter(article.url);
		} else {
			urlRouter(article.url);
			goto(`/youtube/${encodeURIComponent(article.url)}`);
		}
	}

	/** 'missing' = scroll profundo; 'recent' = solo el primer batch (sin scroll). */
	let activeFetch = $state<'recent' | 'missing' | null>(null);

	async function fetchVideos(kind: 'recent' | 'missing') {
		if (scrapStore.isFetchingMissingVideos || !profileId) return;
		activeFetch = kind;
		try {
			await scrapStore.fetchMissingProfileVideos(profileId, { scroll: kind === 'missing' });

			// Videos that were captured are still draining: their titles only
			// reach the list cache when the batch ends, so the summary must
			// wait for it. The synchronous check + registration can't race a
			// drain (no await in between), and runs that already finished are
			// covered by the forced refetch inside regenerateSummary.
			if (articleManager.processing) {
				await new Promise<void>((resolve) => {
					const unsubscribe = articleManager.afterDrain(() => {
						unsubscribe();
						resolve();
					});
				});
			}

			// The summary is an LLM call: it paints its own loading state and
			// must not keep the fetch spinner (or the button) blocked.
			void regenerateSummary();
		} catch (error) {
			console.error('Failed to fetch missing profile videos', error);
		} finally {
			activeFetch = null;
		}
	}

	async function handleFetchMissingVideos() {
		await fetchVideos('missing');
	}

	async function handleFetchRecentVideos() {
		await fetchVideos('recent');
	}
</script>

{#if loading}
	<div class="profile-page">
		<div class="loading-container">
			<div class="loading-indicator"></div>
		</div>
	</div>
{:else if profile}
	<AppTopbar layout="single">
		{#snippet left()}
			<TopbarIdentity
				name={profile?.name}
				thumbSrc={profile?.profilePictureSrc}
				profileId={profile?.id ?? null}
				fallbackIcon="User"
				onBack={handleBack}
				onDropText={handleProfileDropText}
				dropLoading={profileSampleBusy}
				repaint={profileSampleRepaint}
			/>
		{/snippet}
	</AppTopbar>

	<div class="profile-page">
		<PageToolbar>
			{#snippet left()}
				<CategoryEditor value={profileCategoryIds} onChange={handleCategoriesChange} />
			{/snippet}
			{#snippet right()}
				<ProfileFavoriteButton {profileId} />
				<div class="profile-toolbar">
					<Toolbar justify="end" iconSize={20}>
						{#if profileLinkUrl}
							<LinkIcon url={profileLinkUrl} />
						{/if}
						<Icon
							name={activeFetch === 'recent' ? 'Loader2' : 'Zap'}
							class={activeFetch === 'recent' ? 'spin' : ''}
							onClick={handleFetchRecentVideos}
							disabled={scrapStore.isFetchingMissingVideos || loading}
							ariaLabel={isDomain ? 'Fetch recent links' : 'Fetch recent videos'}
							tooltipProps={{
								content: isDomain
									? 'Fetch links from the profile page (same domain)'
									: 'Fetch recent videos (no scroll)'
							}}
						/>
						<Icon
							name={activeFetch === 'missing' ? 'Loader2' : 'RefreshCw'}
							class={activeFetch === 'missing' ? 'spin' : ''}
							onClick={handleFetchMissingVideos}
							disabled={scrapStore.isFetchingMissingVideos || loading}
							ariaLabel={isDomain ? 'Fetch links' : 'Fetch missing videos'}
							tooltipProps={{
								content: isDomain
									? 'Fetch links from the profile page (same domain)'
									: `Fetch missing videos – scroll ${scrapStore.scrollLimit}, capture max ${scrapStore.maxVideos}`
							}}
						/>
						<Icon
							name="FileDigit"
							onClick={openProfileSamples}
							tooltipProps={{ content: 'embedding samples' }}
							ariaLabel="Embedding samples"
						/>
						<DeleteButton
							label="delete profile"
							disabled={isDeleting}
							onConfirm={handleDeleteProfile}
						/>
					</Toolbar>
				</div>
			{/snippet}
		</PageToolbar>

		<div class="profile-page__body">
			{#if summaryText || summaryLoading || summaryError}
				<div class="summary-row page-content">
					{#if summaryLoading}
						<div class="summary-loading">
							<div class="loading-indicator small"></div>
							<span>Generating summary...</span>
						</div>
					{:else if summaryError}
						<div class="summary-error">{summaryError}</div>
						<button type="button" class="summary-action" onclick={regenerateSummary}>Retry</button>
					{:else}
						<MarkdownRenderer content={summaryText} fontSize={0.8} translatable />
					{/if}
				</div>
			{/if}
			<div class="articles-container page-content">
				<ArticleList
					items={articleCacheStore.profileArticles(profileId)}
					contextLabel={profile.name || profileId}
					loading={articleCacheStore.loadingProfileArticles(profileId)}
					hasMore={articleCacheStore.hasMoreProfileArticles(profileId)}
					onLoadMore={() => articleCacheStore.loadMoreProfileArticles(profileId)}
					onArticleClick={handleNavigateToArticle}
					itemTransition={scaleIn}
				/>
			</div>
		</div>
	</div>
{:else}
	<div class="profile-page">
		<div class="empty-state">
			<div class="empty-state-pill">Profile not found</div>
		</div>
	</div>
{/if}

<Modal show={showProfileSamples} onClose={() => (showProfileSamples = false)}>
	<section class="samples">
		<div class="samples-head">
			<h2 class="samples-title">Embedding samples</h2>
			{#if !loadingProfileSamples}
				<span class="samples-count">{profileSamples.length}</span>
			{/if}
		</div>

		{#if profileSamplesError}
			<p class="samples-error">{profileSamplesError}</p>
		{/if}

		{#if loadingProfileSamples}
			<p class="samples-note">Loading…</p>
		{:else if profileSamples.length === 0}
			<p class="samples-note">
				No samples yet. Drag a keyword or selected text onto the profile name.
			</p>
		{:else}
			<ul class="sample-list">
				{#each profileSamples as sample (sample.id)}
					<li class="sample-row">
						<span class="sample-text">{samplePreview(sample.text)}</span>
						<button
							type="button"
							class="sample-delete"
							onclick={() => handleDeleteProfileSample(sample)}
							disabled={deletingProfileSampleId !== null}
							aria-label="Delete sample {sample.text}"
						>
							<Icon name="Trash" size={14} />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</Modal>

<style>
	.profile-page {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		background-image: linear-gradient(
			-30deg,
			rgba(0, 0, 0) 50%,
			color-mix(in srgb, var(--primary-color) 9%, black)
		);
	}

	.profile-page__body {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		padding: 1rem 2rem 7rem 1.5rem;
	}

	:global(.spin) {
		animation: spin 0.8s linear infinite;
	}

	.summary-row {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		margin-bottom: 2rem;
	}

	.summary-loading {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		color: var(--bg-color);
		font-style: italic;
	}

	.loading-indicator.small {
		width: 16px;
		height: 16px;
		border-width: 2px;
	}

	.summary-error {
		color: #ff6666;
		font-size: 0.85rem;
		word-break: break-word;
	}

	.summary-action {
		all: unset;
		align-self: flex-start;
		cursor: pointer;
		padding: 0.35rem 0.9rem;
		border-radius: var(--radius-sm);
		background: rgba(255, 255, 255, 0.1);
		color: var(--primary-color);
		font-size: 0.85rem;
		font-weight: bold;
		transition: background 0.15s;
	}

	.summary-action:hover {
		background: rgba(255, 255, 255, 0.18);
	}

	.loading-container {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		height: 200px;
	}

	.loading-indicator {
		width: 30px;
		height: 30px;
		border: 3px solid rgba(255, 255, 255, 0.2);
		border-top-color: var(--primary-color);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.articles-container {
		width: 100%;
		padding-top: 1.5rem;
		display: flex;
		justify-content: center;
	}

	.profile-toolbar {
		flex: 0 0 auto;
	}

	.profile-toolbar :global(.toolbar) {
		width: auto;
		padding: 0;
	}

	.profile-toolbar :global(button.icon-button) {
		padding: 6px 8px;
	}

	/* LinkIcon's own button has no padding and underlines on hover; keep it
	 * visually aligned with the other icons in this toolbar. */
	.profile-toolbar :global(.link) {
		padding: 6px 8px;
	}

	.profile-toolbar :global(.link:hover) {
		text-decoration: none;
	}

	.empty-state {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 100%;
		padding: 3rem 0;
	}

	.empty-state-pill {
		opacity: 0.6;
		border: 1px dashed var(--primary-color);
		border-radius: var(--radius-lg);
		padding: 7px 20px;
		color: var(--primary-color);
		font-weight: bold;
		font-size: 0.88rem;
		line-height: 1.2;
	}

	.samples {
		width: 100%;
		max-width: 720px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.samples-head {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}

	.samples-title {
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		opacity: 0.6;
		color: var(--primary-color);
		margin: 0;
	}

	.samples-count {
		font-size: 0.75rem;
		opacity: 0.5;
		color: var(--primary-color);
	}

	.samples-note {
		font-size: 0.82rem;
		opacity: 0.55;
		color: var(--primary-color);
		margin: 0;
	}

	.samples-error {
		font-size: 0.82rem;
		color: rgb(255, 140, 109);
		margin: 0;
	}

	.sample-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}

	.sample-row {
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		padding: 0.5rem 0;
		border-bottom: 1px solid rgba(255, 255, 255, 0.08);
	}

	.sample-text {
		font-size: 0.8rem;
		color: var(--primary-color);
		flex: 1;
		min-width: 0;
		overflow-wrap: anywhere;
	}

	.sample-delete {
		opacity: 0.5;
		transition: opacity 0.15s;
		cursor: pointer;
		border: none;
		background: none;
		padding: 0.15rem;
		color: var(--primary-color);
		line-height: 1;
		flex-shrink: 0;
	}

	.sample-delete:hover:not(:disabled) {
		opacity: 1;
	}

	.sample-delete:disabled {
		cursor: default;
		opacity: 0.25;
	}
</style>
