<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import Icon from '@/components/Icon.svelte';
	import DeleteButton from '@/components/DeleteButton.svelte';
	import CategoryFavoriteButton from '@/components/CategoryFavoriteButton.svelte';
	import AppTopbar from '@/components/layout/AppTopbar.svelte';
	import PageToolbar from '@/components/layout/PageToolbar.svelte';
	import TopbarIdentity from '@/components/layout/TopbarIdentity.svelte';
	import Modal from '@/components/Modal.svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import MarkdownRenderer from '@/components/MarkdownRenderer.svelte';
	import Toolbar from '@/components/Toolbar.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { articleFilters, viewState } from '@/stores/viewStore.svelte';
	import { errorStore } from '@/stores/errorStore.svelte';
	import { PendingCaptures } from '@/stores/pendingCaptures.svelte';
	import { generateProfileSummary } from '@/lib/utils/inference/profileSummary';
	import {
		deleteCategory,
		getCategories,
		getCategoryExemplars,
		saveCategory,
		type WebStoreCategoryExemplarRecord
	} from '@/stores/webStore';
	import {
		removeCategoryExemplar,
		removeCategoryExemplarEmbeddings
	} from '@/lib/utils/categoryEmbeddings';
	import { navigateBack, createBackHotkey } from '@/stores/navigationHistory.svelte';
	import { scaleIn } from '@/lib/utils/itemTransitions';

	let categoryId = $derived(page.params.categoryId);
	let categoryName = $derived(page.url.searchParams.get('name') ?? categoryId);
	let categoryDescription = $derived(
		viewState.categories.find((c) => c.id === categoryId)?.description ?? null
	);

	let exemplars = $state<WebStoreCategoryExemplarRecord[]>([]);
	let loadingExemplars = $state(false);
	let deletingId = $state<string | null>(null);
	let exemplarError = $state<string | null>(null);
	let showExemplars = $state(false);
	let deletingCategory = $state(false);
	let deleteError = $state<string | null>(null);
	let summaryText = $state('');
	let summaryLoading = $state(false);
	let summaryError = $state<string | null>(null);
	let displayedSummary = $derived(summaryText || categoryDescription || '');

	const pending = new PendingCaptures();
	$effect(() => {
		pending.sync(articleCacheStore.categoryArticles);
	});
	const placeholderUrls = $derived(viewState.onlyFavorites ? [] : pending.urls);

	let renderedCategoryId = $state<string | undefined>(undefined);
	$effect(() => {
		if (categoryId === renderedCategoryId) return;
		renderedCategoryId = categoryId;
		summaryText = '';
		summaryError = null;
	});

	onMount(() => {
		// Deep links can open this route before the dashboard populates the
		// category list; the description and the favorite star both read from it.
		if (viewState.categories.length === 0) {
			void getCategories().then((categories) => {
				viewState.categories = categories;
			});
		}
	});

	// A capture made from this page is tagged with the category on screen. Only
	// this id is touched: profile/domain facets and the search term belong to
	// the user, not to the route.
	$effect(() => {
		const id = categoryId;
		const name = categoryName;
		if (!articleFilters.has('categories', id)) {
			articleFilters.toggleSingle('categories', id, name);
		}
		return () => {
			if (articleFilters.has('categories', id)) {
				articleFilters.toggleSingle('categories', id, name);
			}
		};
	});

	async function handleDeleteCategory() {
		if (deletingCategory) return;
		deletingCategory = true;
		deleteError = null;
		try {
			await removeCategoryExemplarEmbeddings(categoryId);
			const deleted = await deleteCategory(categoryId);
			if (!deleted) throw new Error('Category was not deleted');
			viewState.categories = await getCategories();
			await navigateBack();
		} catch (error) {
			errorStore.report(error, {
				feature: 'db',
				userMessage: 'Failed to delete the category',
				context: { categoryId }
			});
			deleteError = error instanceof Error ? error.message : 'Failed to delete category';
		} finally {
			deletingCategory = false;
		}
	}

	async function loadExemplars() {
		loadingExemplars = true;
		exemplarError = null;
		try {
			exemplars = await getCategoryExemplars(categoryId);
		} finally {
			loadingExemplars = false;
		}
	}

	async function handleDeleteExemplar(exemplar: WebStoreCategoryExemplarRecord) {
		if (deletingId) return;
		deletingId = exemplar.id;
		exemplarError = null;
		try {
			await removeCategoryExemplar(exemplar.id);
			exemplars = exemplars.filter((entry) => entry.id !== exemplar.id);
		} catch (error) {
			exemplarError = error instanceof Error ? error.message : 'Failed to delete exemplar';
		} finally {
			deletingId = null;
		}
	}

	function exemplarLabel(exemplar: WebStoreCategoryExemplarRecord): string {
		return exemplar.articleTitle?.trim() || exemplar.articleUrl;
	}

	function exemplarPreview(text: string): string {
		const compact = text.replace(/\s+/g, ' ').trim();
		return compact.length > 500 ? `${compact.slice(0, 500)}…` : compact;
	}

	// Not onMount: the query also depends on the only-favorites toggle, so the
	// fetch lives in an effect keyed on the route param + that flag. `force`
	// keeps the old fresh-on-open behavior.
	$effect(() => {
		void articleCacheStore.fetchArticlesByCategory(categoryId, {
			force: true,
			favorite: viewState.onlyFavorites ? true : undefined
		});
	});

	$effect(() => {
		if (showExemplars) void loadExemplars();
	});

	async function regenerateSummary() {
		if (summaryLoading) return;
		const requestedId = categoryId;
		summaryLoading = true;
		summaryError = null;
		try {
			const text = await generateProfileSummary(articleCacheStore.categoryArticles, {
				scope: 'category'
			});
			if (categoryId !== requestedId) return;
			const existing = viewState.categories.find((category) => category.id === categoryId);
			await saveCategory({
				id: categoryId,
				name: existing?.name ?? categoryName,
				description: text
			});
			if (categoryId !== requestedId) return;
			summaryText = text;
			if (existing) {
				viewState.categories = viewState.categories.map((category) =>
					category.id === categoryId ? { ...category, description: text } : category
				);
			} else {
				const categories = await getCategories();
				if (categoryId === requestedId) viewState.categories = categories;
			}
		} catch (error) {
			if (categoryId === requestedId) {
				summaryError = error instanceof Error ? error.message : 'Failed to generate summary';
			}
		} finally {
			summaryLoading = false;
		}
	}

	function handleBack() {
		void navigateBack();
	}

	// ArrowLeft returns to the route this category was opened from.
	createBackHotkey();
</script>

<AppTopbar layout="single">
	{#snippet left()}
		<TopbarIdentity iconName="Tags" name={categoryName} onBack={handleBack} />
	{/snippet}
</AppTopbar>

<div class="category-page">
	<PageToolbar>
		{#snippet right()}
			<CategoryFavoriteButton {categoryId} />
			<div class="category-toolbar">
				<Toolbar justify="end" iconSize={20}>
					<Icon
						name={summaryLoading ? 'Loader2' : 'Sparkles'}
						class={summaryLoading ? 'spin' : ''}
						onClick={regenerateSummary}
						disabled={summaryLoading}
						ariaLabel="Generate category summary"
						tooltipProps={{ content: 'Generate summary from article titles' }}
					/>
					<Icon
						name="FileDigit"
						onClick={() => (showExemplars = true)}
						tooltipProps={{ content: 'embedding examples' }}
						ariaLabel="Embedding examples"
					/>
					<DeleteButton
						label="delete category"
						disabled={deletingCategory}
						onConfirm={handleDeleteCategory}
					/>
				</Toolbar>
			</div>
		{/snippet}
	</PageToolbar>

	<div class="category-page__body">
		{#if deleteError}
			<p class="delete-error">{deleteError}</p>
		{/if}

		{#if displayedSummary || summaryLoading || summaryError}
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
					<MarkdownRenderer content={displayedSummary} fontSize={0.8} translatable />
				{/if}
			</div>
		{/if}

		<div class="articles-container page-content">
			<ArticleList
				groupable
				itemTransition={scaleIn}
				items={articleCacheStore.categoryArticles}
				contextLabel={categoryName}
				loading={articleCacheStore.loadingCategoryArticles}
				hasMore={articleCacheStore.hasMoreCategoryArticles}
				onLoadMore={() => articleCacheStore.loadMoreCategoryArticles()}
				{placeholderUrls}
			/>
		</div>
	</div>
</div>

<Modal show={showExemplars} onClose={() => (showExemplars = false)}>
	<section class="exemplars">
		<div class="exemplars-head">
			<h2 class="exemplars-title">Embedding examples</h2>
			{#if !loadingExemplars}
				<span class="exemplars-count">{exemplars.length}</span>
			{/if}
		</div>

		{#if exemplarError}
			<p class="exemplars-error">{exemplarError}</p>
		{/if}

		{#if loadingExemplars}
			<p class="exemplars-note">Loading…</p>
		{:else if exemplars.length === 0}
			<p class="exemplars-note">
				No examples yet. This category won't be assigned automatically until you feed it from an
				article.
			</p>
		{:else}
			<ul class="exemplar-list">
				{#each exemplars as exemplar (exemplar.id)}
					<li class="exemplar-row">
						<div class="exemplar-body">
							<span class="exemplar-name">{exemplarLabel(exemplar)}</span>
							<span class="exemplar-text">{exemplarPreview(exemplar.text)}</span>
						</div>
						<button
							type="button"
							class="exemplar-delete"
							onclick={() => handleDeleteExemplar(exemplar)}
							disabled={deletingId !== null}
							aria-label="Delete example {exemplarLabel(exemplar)}"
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
	.category-page {
		display: flex;
		flex-direction: column;
		align-items: center;
		min-height: 100vh;
		width: 100%;
	}

	.category-page__body {
		display: flex;
		flex-direction: column;
		align-items: center;
		width: 100%;
		padding: 1rem 2rem 7rem 1.5rem;
	}

	.delete-error {
		font-size: 0.82rem;
		color: rgb(255, 140, 109);
		margin: 1rem 0 0;
	}

	:global(.spin) {
		animation: spin 0.8s linear infinite;
	}

	@keyframes spin {
		to {
			transform: rotate(360deg);
		}
	}

	.summary-row {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 0.75rem;
		margin: 1rem 0 2rem;
	}

	.summary-loading {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		color: var(--bg-color);
		font-style: italic;
	}

	.loading-indicator {
		width: 30px;
		height: 30px;
		border: 3px solid rgba(255, 255, 255, 0.2);
		border-top-color: var(--primary-color);
		border-radius: 50%;
		animation: spin 0.8s linear infinite;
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

	.category-toolbar {
		flex: 0 0 auto;
	}

	.category-toolbar :global(.toolbar) {
		width: auto;
		padding: 0;
	}

	.category-toolbar :global(button.icon-button) {
		padding: 6px 8px;
	}

	.exemplars {
		width: 100%;
		max-width: 720px;
		margin: 0 auto;
		display: flex;
		flex-direction: column;
		gap: 0.5rem;
	}

	.exemplars-head {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
	}

	.exemplars-title {
		font-size: 0.8rem;
		font-weight: 600;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		opacity: 0.6;
		color: var(--primary-color);
		margin: 0;
	}

	.exemplars-count {
		font-size: 0.75rem;
		opacity: 0.5;
		color: var(--primary-color);
	}

	.exemplars-note {
		font-size: 0.82rem;
		opacity: 0.55;
		color: var(--primary-color);
		margin: 0;
	}

	.exemplars-error {
		font-size: 0.82rem;
		color: rgb(255, 140, 109);
		margin: 0;
	}

	.exemplar-list {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
	}

	.exemplar-row {
		display: flex;
		align-items: flex-start;
		gap: 0.75rem;
		padding: 0.5rem 0;
		border-bottom: 1px solid rgba(255, 255, 255, 0.08);
	}

	.exemplar-body {
		display: flex;
		flex-direction: column;
		gap: 0.15rem;
		min-width: 0;
		flex: 1;
	}

	.exemplar-name {
		font-size: 0.85rem;
		color: var(--primary-color);
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.exemplar-text {
		font-size: 0.75rem;
		opacity: 0.5;
		color: var(--primary-color);
	}

	.exemplar-delete {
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

	.exemplar-delete:hover:not(:disabled) {
		opacity: 1;
	}

	.exemplar-delete:disabled {
		cursor: default;
		opacity: 0.25;
	}

	.articles-container {
		width: 100%;
		padding-top: 4.5rem;
		display: flex;
		justify-content: center;
	}
</style>
