import { getProfileSummary } from '@/stores/webStore';
import { deferredTooltip, type DeferredTooltipOptions } from './tooltip';

export interface ProfileTooltipOptions extends Omit<DeferredTooltipOptions, 'key' | 'load'> {
	/** Profile or domain id: hovering lazily fetches its generated summary
	 * (memoized per session by `getProfileSummary`) and shows it as a summary
	 * tooltip titled with `content`. */
	profileId?: string | null;
}

/**
 * `deferredTooltip` bound to the profile-summary store: `content` is the
 * always-present label (name, url…); once the summary arrives on hover it
 * becomes the tooltip content and the label its title. Without `profileId`
 * (or with an unknown one) it degrades to the plain tooltip.
 */
export function profileTooltip(node: HTMLElement, options: ProfileTooltipOptions = {}) {
	const deferred = deferredTooltip(node, toDeferred(options));
	return {
		update(next: ProfileTooltipOptions = {}) {
			deferred.update(toDeferred(next));
		},
		destroy() {
			deferred.destroy();
		}
	};
}

function toDeferred({
	profileId = null,
	...tooltip
}: ProfileTooltipOptions): DeferredTooltipOptions {
	return {
		...tooltip,
		key: profileId,
		load: profileId ? () => getProfileSummary(profileId) : null
	};
}
