<script lang="ts">
	import { page } from '$app/state';
	import Icon from '@/components/Icon.svelte';
	import DeleteButton from '@/components/DeleteButton.svelte';
	import ProfileTopbar from '@/components/ProfileTopbar.svelte';
	import Modal from '@/components/Modal.svelte';
	import ArticleList from '@/components/ArticleList.svelte';
	import { articleCacheStore } from '@/stores/articleCacheStore.svelte';
	import { viewState } from '@/stores/viewStore.svelte';
	import { errorStore } from '@/stores/errorStore.svelte';
	import {
		deleteCategory,
		getCategories,
		getCategoryExemplars,
		type WebStoreCategoryExemplarRecord
	} from '@/stores/webStore';
	import {
		removeCategoryExemplar,
		removeCategoryExemplarEmbeddings
	} from '@/lib/utils/categoryEmbeddings';
	import { navigateBack, createBackHotkey } from '@/stores/navigationHistory.svelte';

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

	function handleBack() {
		void navigateBack();
	}

	// ArrowLeft returns to the route this category was opened from.
	createBackHotkey();
</script>

<div class="category-page">
	<ProfileTopbar
		iconName="Tags"
		name={categoryName}
		nameDetail={`id: ${categoryId}`}
		onBack={handleBack}
	>
		{#snippet actions()}
			<DeleteButton
				label="delete category"
				disabled={deletingCategory}
				onConfirm={handleDeleteCategory}
			/>
			<Icon
				name="FileDigit"
				onClick={() => (showExemplars = true)}
				tooltipProps={{ content: 'embedding examples' }}
				ariaLabel="Embedding examples"
			/>
		{/snippet}
	</ProfileTopbar>

	{#if deleteError}
		<p class="delete-error">{deleteError}</p>
	{/if}

	{#if categoryDescription}
		<p class="category-description">{categoryDescription}</p>
	{/if}

	<div class="articles-container">
		<ArticleList
			groupable
			items={articleCacheStore.categoryArticles}
			loading={articleCacheStore.loadingCategoryArticles}
			hasMore={articleCacheStore.hasMoreCategoryArticles}
			onLoadMore={() => articleCacheStore.loadMoreCategoryArticles()}
		/>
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
		padding-top: 1rem;
		padding-left: 1.5rem;
		padding-right: 2rem;
		padding-bottom: 7rem;
		width: 100%;
	}

	.delete-error {
		font-size: 0.82rem;
		color: rgb(255, 140, 109);
		margin: 1rem 0 0;
	}

	.category-description {
		font-size: 0.9rem;
		color: var(--primary-color);
		opacity: 0.6;
		margin: 1rem 0 2rem;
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
	}
</style>
