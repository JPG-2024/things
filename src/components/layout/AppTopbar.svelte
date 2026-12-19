<script lang="ts">
	import type { Snippet } from 'svelte';
	import Toolbar from '@/components/Toolbar.svelte';

	interface Props {
		layout?: 'single' | 'dashboard';
		left?: Snippet;
		center?: Snippet;
		right?: Snippet;
		class?: string;
	}

	let { layout = 'single', left, center, right, class: className = '' }: Props = $props();
</script>

<header class="app-topbar app-topbar--{layout} {className}">
	<div class="app-topbar__inner app-topbar__grid page-content">
		<Toolbar layout="grid" iconSize={20} gap="0.8rem">
			<div class="topbar-region topbar-region--left">{@render left?.()}</div>
			<div class="topbar-region topbar-region--center">{@render center?.()}</div>
			<div class="topbar-region topbar-region--right">{@render right?.()}</div>
		</Toolbar>
	</div>
</header>

<style>
	.app-topbar {
		--toolbar-padding: 12px;
		position: sticky;
		top: 0;
		z-index: 10;
		width: 100%;
		flex-shrink: 0;
		padding: var(--toolbar-padding) 4rem;
		background: var(--toolbar-gradient);
		border-bottom: 1px solid rgba(255, 255, 255, 0.103);
	}

	.app-topbar__inner {
		padding-inline: 1rem;
	}

	.topbar-region {
		min-width: 0;
	}

	/* Single row: identity/title on the left, optional center/actions right. */
	.app-topbar--single .app-topbar__grid {
		--toolbar-grid-columns: minmax(0, 1fr) auto auto;
		--toolbar-grid-areas: 'left center right';
	}

	.app-topbar--single .topbar-region--left {
		grid-area: left;
		display: flex;
		align-items: center;
		gap: 1rem;
		min-width: 0;
	}

	.app-topbar--single .topbar-region--center {
		grid-area: center;
		display: flex;
		align-items: center;
		justify-self: center;
		width: max-content;
		max-width: 100%;
	}

	.app-topbar--single .topbar-region--right {
		grid-area: right;
		display: flex;
		align-items: center;
		justify-self: end;
		justify-content: flex-end;
		gap: 1rem;
	}

	/* Dashboard: leading (title + search) | tabs | actions. */
	.app-topbar--dashboard .app-topbar__grid {
		--toolbar-grid-columns: 1fr auto 1fr;
		--toolbar-grid-areas: 'leading tabs actions';
	}

	.app-topbar--dashboard .topbar-region--left {
		grid-area: leading;
		display: flex;
		align-items: center;
		gap: 1rem;
	}

	.app-topbar--dashboard .topbar-region--center {
		grid-area: tabs;
		display: flex;
		align-items: center;
		justify-self: center;
		width: max-content;
		max-width: 100%;
	}

	.app-topbar--dashboard .topbar-region--right {
		grid-area: actions;
		display: flex;
		align-items: center;
		justify-self: end;
		justify-content: flex-end;
		row-gap: 0.3rem;
	}

	/* Below ~1200px title + search + tabs + toolbar stop fitting in one row.
	   Only the tabs wrap: row 1 keeps `title | search | actions`, row 2 gives
	   the tabs a full-width centered strip. */
	@media (max-width: 1200px) {
		.app-topbar--dashboard .app-topbar__grid {
			--toolbar-grid-columns: auto minmax(0, 1fr) auto;
			--toolbar-grid-areas: 'title search tabs tabs tabs actions';
		}

		.app-topbar--dashboard .topbar-region--left {
			display: contents;
		}
	}

	/* Even narrower: the search drops to its own row as it did before, while
	   the tabs stay on the last row. */
	@media (max-width: 1000px) {
		.app-topbar--dashboard .app-topbar__grid {
			--toolbar-grid-areas: 'title search actions' 'tabs tabs tabs';
		}
	}
</style>
