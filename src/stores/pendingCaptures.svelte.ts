import { SvelteSet } from 'svelte/reactivity';
import { articleManager } from '@/runners/articleManager.svelte';
import type { ArticleRecord } from '@/stores/webStore';

/**
 * Links captured in the background but not yet reflected in a list.
 *
 * The manager drops an entry as soon as its run ends, while the lists repaint
 * on queue drain. Keeping the url until it shows up in `items` covers that gap:
 * a skeleton is replaced by the real card, never by an empty list.
 */
export class PendingCaptures {
	urls = $state<string[]>([]);
	private known = new SvelteSet<string>();

	sync(items: ArticleRecord[]): void {
		const active = articleManager.active;
		const inFlight = new SvelteSet<string>();

		if (active && (active.mode === 'metadata' || this.known.has(active.url))) {
			this.known.add(active.url);
			inFlight.add(active.url);
		}
		for (const entry of articleManager.queue) {
			if (entry.options.mode === 'metadata') {
				this.known.add(entry.url);
				inFlight.add(entry.url);
			}
		}

		const itemUrls = new SvelteSet<string>();
		for (const item of items) {
			if (item.url) itemUrls.add(item.url);
		}
		for (const url of [...this.known]) {
			// A finished run that never produced a card (a failure) is not
			// pending anymore; neither is a capture the user opened in full mode.
			if (!inFlight.has(url) && !itemUrls.has(url)) this.known.delete(url);
		}
		this.urls = [...inFlight].filter((url) => !itemUrls.has(url));
	}
}
