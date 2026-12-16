import { viewState } from '@/stores/viewStore.svelte';
import { appLog } from '@/lib/utils/appLog';
import { createAdaptivePoller } from '@/lib/utils/adaptivePoller';

const POLL_INTERVAL_MS = 15000;
const POLL_MAX_INTERVAL_MS = 60000;
const REQUEST_TIMEOUT_MS = 4000;

interface ServiceProbe {
	up: boolean;
	models: string[];
}

function trimTrailingSlash(url: string): string {
	return url.replace(/\/+$/, '');
}

async function fetchWithTimeout(url: string): Promise<Response | null> {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		return await fetch(url, { signal: controller.signal });
	} catch {
		return null;
	} finally {
		clearTimeout(timeout);
	}
}

async function fetchOk(url: string): Promise<boolean> {
	const response = await fetchWithTimeout(url);
	if (!response) return false;
	if (!response.ok) {
		void response.body?.cancel().catch(() => {});
		return false;
	}
	return true;
}

function parseModelIds(payload: unknown): string[] {
	if (typeof payload !== 'object' || payload === null) return [];
	const record = payload as Record<string, unknown>;
	const ids: string[] = [];
	for (const list of [record.data, record.models]) {
		if (!Array.isArray(list)) continue;
		for (const entry of list) {
			if (typeof entry === 'string') {
				const id = entry.trim();
				if (id) ids.push(id);
				continue;
			}
			if (typeof entry !== 'object' || entry === null) continue;
			const item = entry as Record<string, unknown>;
			for (const value of [item.id, item.model, item.name]) {
				if (typeof value === 'string' && value.trim()) {
					ids.push(value.trim());
					break;
				}
			}
		}
	}
	return Array.from(new Set(ids));
}

async function probeService(baseUrl: string): Promise<ServiceProbe> {
	const url = trimTrailingSlash(baseUrl);
	const modelsResponse = await fetchWithTimeout(`${url}/v1/models`);
	if (modelsResponse?.ok) {
		let models: string[] = [];
		try {
			models = parseModelIds(await modelsResponse.json());
		} catch {
			// Keep the service online even when the payload is not JSON.
		}
		return { up: true, models };
	}
	if (modelsResponse) {
		void modelsResponse.body?.cancel().catch(() => {});
	}
	return { up: await fetchOk(`${url}/health`), models: [] };
}

function sameModels(current: string[], next: string[]): boolean {
	return current.length === next.length && current.every((value, index) => value === next[index]);
}

/**
 * Probe both llama-server instances, sync health flags and the model ids
 * discovered from `/v1/models` into `viewState`. Servers are started manually.
 */
export async function refreshLlamaHealth(): Promise<void> {
	const wasInferenceUp = viewState.inferenceServiceUp;
	const wasEmbeddingsUp = viewState.embeddingsServiceUp;
	const [inference, embeddings] = await Promise.all([
		probeService(viewState.llamaBaseUrl),
		probeService(viewState.embeddingsBaseUrl)
	]);
	viewState.inferenceServiceUp = inference.up;
	viewState.embeddingsServiceUp = embeddings.up;

	const inferenceModels = inference.up ? inference.models : [];
	const embeddingsModels = embeddings.up ? embeddings.models : [];
	if (!sameModels(viewState.inferenceModels, inferenceModels)) {
		viewState.inferenceModels = inferenceModels;
	}
	if (!sameModels(viewState.embeddingsModels, embeddingsModels)) {
		viewState.embeddingsModels = embeddingsModels;
	}

	// Only transitions are logged: a steady state polled every 15 s must not
	// flood the durable log.
	if (inference.up !== wasInferenceUp) {
		appLog.info('inference', `llama:inference ${inference.up ? 'up' : 'down'}`);
	}
	if (embeddings.up !== wasEmbeddingsUp) {
		appLog.info('inference', `llama:embeddings ${embeddings.up ? 'up' : 'down'}`);
	}
}

/**
 * Poll both services and mirror their health into `viewState`.
 * Adaptive: skips cycles while the window is hidden and backs off (15 → 30 →
 * 60 s) while either server is down. Returns a stop function for cleanup.
 */
export function startLlamaHealthPolling(): () => void {
	return createAdaptivePoller({
		intervalMs: POLL_INTERVAL_MS,
		maxIntervalMs: POLL_MAX_INTERVAL_MS,
		refresh: refreshLlamaHealth,
		isAllUp: () => viewState.inferenceServiceUp && viewState.embeddingsServiceUp,
		label: 'llama'
	});
}
