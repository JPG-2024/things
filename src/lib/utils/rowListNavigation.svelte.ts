import { onDestroy } from 'svelte';
import { createHotkey } from '@tanstack/svelte-hotkeys';

const PAGE_SELECTION_STEP = 2;
const LOAD_MORE_PREFETCH_DISTANCE = 2;

export interface RowListNavigationOptions<T> {
	items: () => T[];
	keyOf: (item: T) => string;
	isEnabled: () => boolean;
	getContainer: () => HTMLElement | undefined;
	onActivate: (item: T) => void;
	onSelectionChange?: (item: T | null) => void;
	hasMore: () => boolean;
	loading: () => boolean;
	onLoadMore?: () => void | Promise<void>;
}

export function createRowListNavigation<T>(options: RowListNavigationOptions<T>) {
	let activeKey = $state<string | null>(null);
	let pendingLoadMore: Promise<void> | null = null;

	const items = $derived(options.items());

	function requestLoadMore() {
		if (!options.onLoadMore || pendingLoadMore !== null) return;
		if (!options.hasMore() || options.loading()) return;
		pendingLoadMore = Promise.resolve()
			.then(() => options.onLoadMore?.())
			.catch((error: unknown) => {
				console.error('Load more failed:', error);
			})
			.finally(() => {
				pendingLoadMore = null;
			});
	}

	function moveSelection(delta: number) {
		if (!options.isEnabled() || items.length === 0) return;
		const currentIndex =
			activeKey === null ? -1 : items.findIndex((item) => options.keyOf(item) === activeKey);
		const nextIndex =
			currentIndex === -1 ? 0 : Math.max(0, Math.min(currentIndex + delta, items.length - 1));
		const next = items[nextIndex];
		if (!next || options.keyOf(next) === activeKey) {
			if (delta > 0 && nextIndex >= items.length - 1) requestLoadMore();
			return;
		}
		activeKey = options.keyOf(next);
		options.onSelectionChange?.(next);
		if (delta > 0 && nextIndex >= items.length - 1 - LOAD_MORE_PREFETCH_DISTANCE) {
			requestLoadMore();
		}
	}

	function activateActive() {
		if (!options.isEnabled() || activeKey === null) return;
		const item = items.find((candidate) => options.keyOf(candidate) === activeKey);
		if (!item) return;
		options.onActivate(item);
	}

	const hotkeyOptions = () => ({
		enabled: options.isEnabled(),
		ignoreInputs: true,
		stopPropagation: true,
		preventDefault: true
	});

	createHotkey('ArrowDown', () => moveSelection(1), hotkeyOptions);
	createHotkey('ArrowUp', () => moveSelection(-1), hotkeyOptions);
	createHotkey('PageDown', () => moveSelection(PAGE_SELECTION_STEP), hotkeyOptions);
	createHotkey('PageUp', () => moveSelection(-PAGE_SELECTION_STEP), hotkeyOptions);
	createHotkey(
		'Enter',
		() => activateActive(),
		() => ({
			...hotkeyOptions(),
			enabled: options.isEnabled() && activeKey !== null
		})
	);

	$effect(() => {
		if (activeKey === null) return;
		if (items.some((item) => options.keyOf(item) === activeKey)) return;
		activeKey = null;
		options.onSelectionChange?.(null);
	});

	$effect(() => {
		const key = activeKey;
		if (!key) return;
		const container = options.getContainer();
		if (!container) return;
		const element = container.querySelector(`[data-cell-key="${CSS.escape(key)}"]`);
		element?.scrollIntoView({ block: 'nearest' });
	});

	onDestroy(() => {
		options.onSelectionChange?.(null);
	});

	return {
		get activeKey() {
			return activeKey;
		},
		moveSelection,
		activateActive,
		requestLoadMore
	};
}
