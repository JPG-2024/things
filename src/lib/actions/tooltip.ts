import {
	calculatePopupPosition,
	type PopupPosition,
	type PopupPositionInput
} from '@/lib/position';

export interface TooltipOptions {
	/** Text rendered in the tooltip. Empty/undefined (with no `title`) disables it. */
	content?: string | null;
	/** Optional bold line rendered above `content` (e.g. a profile name). */
	title?: string | null;
	position?: PopupPositionInput;
	/** Show even while an ancestor PopupMenu is open (popup content wanting its own tooltips). */
	ignoreMenuCtx?: boolean;
	/** Visual variant applied to the shared tooltip element (e.g. larger article titles). */
	variant?: 'title' | 'summary';
}

interface ResolvedOptions {
	content: string;
	title: string;
	position: PopupPositionInput;
	ignoreMenuCtx: boolean;
	variant?: 'title' | 'summary';
}

const GAP = 8;
const SIDES: PopupPosition[] = ['top', 'bottom', 'left', 'right'];
// Marks a PopupMenu that is currently open. Kept as a DOM attribute (instead of
// a Svelte context) so a plain action, which has no component instance, can
// honor the same "my own menu suppresses me" rule.
const POPUP_OPEN_SELECTOR = '[data-popup-open]';

// One floating element for the whole app. A wheel of entity cards mounts one
// tooltip host per thumbnail; a per-instance body portal put a hidden node in
// `document.body` for every single one of them.
let tooltipEl: HTMLElement | null = null;
let anchorEl: HTMLElement | null = null;
let active: ResolvedOptions | null = null;
let trackingMove = false;

function resolve(options: TooltipOptions): ResolvedOptions {
	return {
		content: options.content ?? '',
		title: options.title ?? '',
		position: options.position ?? 'bottom',
		ignoreMenuCtx: options.ignoreMenuCtx ?? false,
		variant: options.variant
	};
}

function hasContent(options: ResolvedOptions): boolean {
	return Boolean(options.content || options.title);
}

function ensureElement(): HTMLElement {
	if (tooltipEl) return tooltipEl;
	const el = document.createElement('div');
	el.className = 'tooltip';
	el.setAttribute('role', 'tooltip');
	document.body.appendChild(el);
	tooltipEl = el;
	return el;
}

function setSide(side: PopupPosition): void {
	for (const candidate of SIDES) {
		tooltipEl?.classList.toggle(`tooltip-${candidate}`, candidate === side);
	}
}

function setVariant(variant: ResolvedOptions['variant']): void {
	tooltipEl?.classList.toggle('tooltip-title', variant === 'title');
	tooltipEl?.classList.toggle('tooltip-summary', variant === 'summary');
}

function position(): void {
	if (!tooltipEl || !anchorEl || !active) return;
	const coords = calculatePopupPosition(
		anchorEl.getBoundingClientRect(),
		tooltipEl.offsetWidth,
		tooltipEl.offsetHeight,
		GAP,
		active.position
	);
	tooltipEl.style.left = `${coords.x}px`;
	tooltipEl.style.top = `${coords.y}px`;
	setSide(coords.effectivePosition);
}

function handleMove(): void {
	position();
}

// The listener exists only while something is hovered, so idle pages pay
// nothing; a single one serves every host on the page.
function startTracking(): void {
	if (trackingMove) return;
	trackingMove = true;
	window.addEventListener('mousemove', handleMove);
}

function stopTracking(): void {
	if (!trackingMove) return;
	trackingMove = false;
	window.removeEventListener('mousemove', handleMove);
}

function show(host: HTMLElement, options: ResolvedOptions): void {
	const el = ensureElement();
	anchorEl = host;
	active = options;
	el.replaceChildren();
	if (options.title) {
		const heading = document.createElement('strong');
		heading.className = 'tooltip-heading';
		heading.textContent = options.title;
		el.appendChild(heading);
	}
	if (options.content) el.appendChild(document.createTextNode(options.content));
	// Apply the variant before measuring: a larger font changes the box size
	// that `position()` reads. `show()` is the single source of truth, so a
	// stale variant from the previous host can never leak into this one.
	setVariant(options.variant);
	// Measure after the content is in place: the element is `visibility:hidden`
	// (not `display:none`), so its box is already laid out.
	position();
	el.classList.add('visible');
	startTracking();
}

function hide(host?: HTMLElement): void {
	// A leave from the previous host can arrive after the next enter; never let
	// it drop the tooltip that is now anchored somewhere else.
	if (host && anchorEl !== host) return;
	anchorEl = null;
	active = null;
	stopTracking();
	tooltipEl?.classList.remove('visible');
}

/** Dismiss the visible tooltip (e.g. a PopupMenu opening under the pointer). */
export function hideTooltip(): void {
	hide();
}

export function tooltip(node: HTMLElement, options: TooltipOptions = {}) {
	let resolved = resolve(options);
	let hovered = false;

	// `hovered` tracks the pointer even without content: a host whose content
	// arrives late (e.g. a lazily fetched profile summary) must pop the tooltip
	// on the *first* hover, when `update()` lands while still inside the node.
	function maybeShow(): void {
		if (!hovered || !hasContent(resolved)) return;
		if (!resolved.ignoreMenuCtx && node.closest(POPUP_OPEN_SELECTOR)) return;
		show(node, resolved);
	}

	function handleEnter(): void {
		hovered = true;
		maybeShow();
	}

	function handleLeave(): void {
		if (!hovered) return;
		hovered = false;
		hide(node);
	}

	node.addEventListener('mouseenter', handleEnter);
	node.addEventListener('mouseleave', handleLeave);

	return {
		update(next: TooltipOptions = {}) {
			resolved = resolve(next);
			if (!hasContent(resolved)) {
				hide(node);
				return;
			}
			maybeShow();
		},
		destroy() {
			node.removeEventListener('mouseenter', handleEnter);
			node.removeEventListener('mouseleave', handleLeave);
			if (hovered) {
				hovered = false;
				hide(node);
			}
		}
	};
}

export interface DeferredTooltipOptions extends TooltipOptions {
	/** Fetches the deferred content; runs at most once per hover episode. */
	load?: (() => Promise<string | null>) | null;
	/** Identity of the deferred data: changing it drops the cached result. */
	key?: unknown;
}

/**
 * Tooltip whose `content` may arrive after the first hover: while `load` is
 * pending (or absent) the base options render as-is; once it resolves, the
 * tooltip re-renders with the loaded text as `content` and the original label
 * promoted to `title` (summary variant). The wrapper never blocks the pointer:
 * the base `tooltip` action re-shows via its `update()` while still hovered.
 */
export function deferredTooltip(node: HTMLElement, options: DeferredTooltipOptions = {}) {
	// Picks the `TooltipOptions` fields out of the deferred input (drop `load`/`key`).
	function toBase(opts: DeferredTooltipOptions): TooltipOptions {
		return {
			content: opts.content,
			title: opts.title,
			position: opts.position,
			ignoreMenuCtx: opts.ignoreMenuCtx,
			variant: opts.variant
		};
	}

	function project(opts: DeferredTooltipOptions): TooltipOptions {
		const base = toBase(opts);
		if (result === null) return base;
		return {
			...base,
			title: base.title ?? base.content ?? '',
			content: result,
			variant: base.variant ?? 'summary'
		};
	}

	let current = options;
	let result: string | null = null;
	let requested = false;
	let lastKey = options.key;
	// Discards a `load()` that resolves after the key changed under it.
	let epoch = 0;

	const tip = tooltip(node, project(options));

	function handleEnter(): void {
		if (!current.load || requested) return;
		requested = true;
		const requestEpoch = epoch;
		current.load().then((loaded) => {
			if (requestEpoch !== epoch) return;
			result = loaded;
			tip.update(project(current));
		});
	}

	// A leave ends the episode: the next hover may refetch (the summary can be
	// generated while the pointer is away; the store memo decides the cost).
	function handleLeave(): void {
		requested = false;
	}

	node.addEventListener('mouseenter', handleEnter);
	node.addEventListener('mouseleave', handleLeave);

	return {
		update(next: DeferredTooltipOptions = {}) {
			if (next.key !== lastKey) {
				lastKey = next.key;
				result = null;
				requested = false;
				epoch += 1;
			}
			current = next;
			tip.update(project(next));
		},
		destroy() {
			node.removeEventListener('mouseenter', handleEnter);
			node.removeEventListener('mouseleave', handleLeave);
			tip.destroy();
		}
	};
}
