import { invoke, isTauri } from '@tauri-apps/api/core';
import { viewState } from '@/stores/viewStore.svelte';
import { ttsState } from '@/stores/ttsStore.svelte';
import { errorStore } from '@/stores/errorStore.svelte';
import { articleManager } from '@/runners/articleManager.svelte';
import { extractValidUrl, handlePasteUrl } from '@/lib/utils/pasteUrl';
import { extractUrlList, isUrlList } from '@/lib/utils/url';
import { ensureAudioContext } from '@/lib/audioContextManager';

/** Must match `GLOBAL_CLIPBOARD_TRIGGER_EVENT` in the Rust backend. */
export const GLOBAL_CLIPBOARD_TRIGGER_EVENT = 'global-clipboard-trigger';
/** Must match `GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT` in the Rust backend. */
export const GLOBAL_CAPTURE_ONLY_TRIGGER_EVENT = 'global-capture-only-trigger';

/**
 * Human-readable fallback triggers. Must stay in sync with the Rust backend;
 * the desktop may let the user rebind them, in which case the shortcut store
 * reports the real keys.
 */
export const GLOBAL_CLIPBOARD_TRIGGER_LABEL = 'Super + Alt + ↓';
export const GLOBAL_CAPTURE_ONLY_TRIGGER_LABEL = 'Super + Alt + ↑';

/**
 * Reads the clipboard once. The Tauri command is the desktop path; the
 * browser fallback keeps `bun run dev` (no shell) usable.
 */
export async function readClipboardText(): Promise<string> {
	if (isTauri()) return invoke<string>('read_clipboard_text');
	return (await navigator.clipboard?.readText?.()) ?? '';
}

/**
 * Extracts dropped text from a drag-and-drop transfer. Browsers expose a
 * dragged link mainly as `text/uri-list` (newline-separated, `#` comments
 * allowed), with `text/plain` as fallback. Multi-link drops are joined with
 * newlines so `handlePasteUrl` treats them as a batch.
 */
export function extractDroppedText(dataTransfer: DataTransfer | null): string {
	if (!dataTransfer) return '';

	const uriList = dataTransfer.getData('text/uri-list');
	if (uriList) {
		const urls = uriList
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith('#'));
		if (urls.length) return urls.join('\n');
	}

	return dataTransfer.getData('text/plain').trim();
}

/**
 * Routes clipboard content through the URL/raw pipeline.
 *
 * `handlePasteUrl` is the only entry point: it owns the "capture in the
 * background" branch, so the clipboard path inherits it for free.
 */
export async function handleClipboardContent(text: string): Promise<void> {
	const trimmed = text.trim();
	if (!trimmed) return;

	if (viewState.processingUrl || viewState.loading) {
		// Something is running: the url is queued by the manager instead.
		articleManager.enqueue(trimmed);
		return;
	}

	await handlePasteUrl(trimmed);
}

/**
 * Reads the clipboard once and hands it to the read-aloud branch or to
 * {@link handleClipboardContent}.
 *
 * Called by the global shortcut and by the dashboard title click. With
 * "read copied text" on, copied prose is spoken instead of captured; URL lists
 * keep going through the capture pipeline so links are never read aloud.
 */
export async function readClipboardAndHandle(): Promise<void> {
	try {
		const clipboardText = await readClipboardText();
		console.debug('[clipboard-shortcut] event received', {
			length: clipboardText?.length ?? 0
		});

		const trimmed = (clipboardText ?? '').trim();
		if (!trimmed) return;

		if (viewState.clipboardTtsEnabled && !isUrlList(trimmed)) {
			void ensureAudioContext();
			await ttsState.generateFromClipboard(trimmed);
			return;
		}

		await handleClipboardContent(trimmed);
	} catch (error) {
		console.warn('[clipboard-shortcut] error', error);
	}
}

/**
 * One-shot capture from the OS-global shortcut: every link on the clipboard
 * goes to the background pipeline regardless of `captureOnlyOnPaste`. Prose is
 * ignored — it has no article to capture.
 */
export async function captureClipboardLinks(): Promise<void> {
	try {
		const clipboardText = await readClipboardText();
		const trimmed = (clipboardText ?? '').trim();
		if (!trimmed) return;
		if (extractUrlList(trimmed).length === 0 && extractValidUrl(trimmed) === null) return;

		await handlePasteUrl(trimmed, { forceCaptureOnly: true });
	} catch (error) {
		errorStore.report(error, {
			feature: 'ui',
			userMessage: 'Could not capture the links from the clipboard',
			context: { source: 'global-capture-shortcut' }
		});
	}
}
