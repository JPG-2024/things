/**
 * Conversation state, keyed by chat slot id.
 *
 * A slot owns everything that must survive a route change: the scope captured
 * when the chat was opened, the transcript, and an in-flight stream. The view
 * only renders a slot and forwards user intents, so navigating away from
 * `/chat/[id]` mid-answer does not abort it.
 */
import { SvelteMap } from 'svelte/reactivity';
import { ensureAudioContext } from '@/lib/audioContextManager';
import { ttsState } from '@/stores/ttsStore.svelte';
import { LANG_NAMES } from '@/constants';
import { loadingStore } from '@/stores/loadingStore.svelte';
import { errorStore } from '@/stores/errorStore.svelte';
import { viewState, type ChatReasoningEffort } from '@/stores/viewStore.svelte';
import {
	captureCurrentArticleList,
	type CurrentArticleListSnapshot
} from '@/stores/currentArticleList';
import {
	chatCompletions,
	type LlamaChatCompletionsRequest
} from '@/lib/utils/inference/chat-completions-provider';
import { retrieveContextChunks, type SearchChunkResult } from '@/lib/utils/embeddingStore';
import type { ChatScope } from '@/lib/utils/chatScope';
import { answerWindows, type QuestionMessage } from '@/lib/utils/questionWindows';
import { readRawContent } from '@/lib/utils/rawContent';
import { createReasoningTagSplitter, splitThoughtTags } from '@/lib/utils/inference/reasoningTags';
import { ReasoningSegmentCollector, type ReasoningSegment } from '@/lib/utils/reasoningSegments';
import { generateReasoningTitle } from '@/lib/utils/inference/reasoningTitle';
import { translateText } from '@/lib/utils/inference/translation';
import { runAgentLoop, type AgentArticle } from '@/runners/agent/loop';
import {
	cloneAgent,
	hasAgentTools,
	resolveAgentSystemPrompt,
	resolveAgentTools,
	type ChatAgentDefinition
} from '@/runners/agent/definitions';

export interface AgentStep {
	id: string;
	name: string;
	args: string;
	result: string;
	done: boolean;
}

export interface ChatMessage {
	id: string;
	role: 'user' | 'assistant' | 'reasoning';
	content: string;
	done: boolean;
	/** One panel per trace; only reasoning messages carry them. */
	segments?: ReasoningSegment[];
	sources?: SearchChunkResult[];
	/** Scope label when a scoped retrieval came back empty, for the hint. */
	scopeMiss?: string;
	steps?: AgentStep[];
	articleBriefs?: AgentArticle[];
}

function sameScope(a: ChatScope, b: ChatScope): boolean {
	return (
		a.kind === b.kind &&
		a.articleUrl === b.articleUrl &&
		a.profileId === b.profileId &&
		a.category === b.category &&
		a.text === b.text
	);
}

/** One conversation. Fields are individually reactive, even inside SvelteMap. */
export class ChatSlot {
	/** Scope captured when the chat was opened; null until then (whole library). */
	scope: ChatScope | null = $state(null);
	/** Compact snapshot of the article list the chat was opened from. */
	listContext: CurrentArticleListSnapshot | null = null;
	searchEnabled: boolean = $state(viewState.chatSearchEnabled);
	messages: ChatMessage[] = $state([]);
	userPrompt: string = $state('');

	streamedText: string = $state('');
	streamedSteps: AgentStep[] = $state([]);
	streamedArticles: AgentArticle[] = $state([]);
	windowStatus: string | null = $state(null);
	streaming: boolean = $state(false);
	searching: boolean = $state(false);
	error: string | null = $state(null);
	activeAssistantId: string | null = $state(null);
	/**
	 * Language the outgoing user text is translated into before it reaches the
	 * model. The settings language means "original": no translation, no suffix
	 * override. `viewState.language` is never written.
	 */
	targetLang: string = $state(viewState.language);
	translating: boolean = $state(false);

	/** Bumped on stream events so the view can schedule a scroll. */
	scrollPulse: number = $state(0);

	/** Full-text scope: body cached per url; last divisor that fit is reused. */
	fullTextCache: { url: string; content: string } | null = null;
	/** `key` is the article url, or `'inline'` for clipboard/text scopes. */
	fullTextDivisor: { key: string; divisor: number } | null = null;
	/** Bumped by reset so a retrieval landing afterwards is discarded. */
	requestEpoch = 0;
	abortController: AbortController | null = null;

	touch(): void {
		this.scrollPulse++;
	}
}

class ChatState {
	readonly slots = new SvelteMap<string, ChatSlot>();
	/** Slot whose floating composer is open; null when it is closed. */
	composerOpenFor: string | null = $state(null);
	/** Bumped by a host asking the mounted bar to focus its textarea. */
	focusPulse = $state(0);

	getSlot(id: string): ChatSlot {
		let slot = this.slots.get(id);
		if (!slot) {
			slot = new ChatSlot();
			this.slots.set(id, slot);
		}
		return slot;
	}

	setScope(id: string, scope: ChatScope): void {
		const slot = this.getSlot(id);
		// Opening a different context starts a new conversation: mixing turns
		// about two articles under one scope would make the retrieval filter
		// meaningless for the earlier ones. Re-opening the same scope keeps it.
		if (slot.scope && !sameScope(slot.scope, scope)) this.resetSlot(id);
		slot.scope = scope;
		// A launcher forces "this article"/inline-text scope plus retrieval on.
		if (scope.kind === 'article' || scope.kind === 'text') {
			slot.searchEnabled = true;
			viewState.chatSearchScope = 'view';
		}
	}

	openComposer(id: string): void {
		this.composerOpenFor = id;
	}

	closeComposer(): void {
		this.composerOpenFor = null;
	}

	requestFocus(): void {
		this.focusPulse++;
	}

	clearDraft(id: string): void {
		this.getSlot(id).userPrompt = '';
	}

	/**
	 * Sends the floating composer's draft under the scope of the route it was
	 * opened on and closes it. Returns false when there was nothing to send
	 * (empty draft or a busy slot), so the caller does not navigate.
	 */
	sendFromComposer(id: string, scope: ChatScope): boolean {
		const slot = this.getSlot(id);
		const prompt = slot.userPrompt.trim();
		if (!prompt || slot.streaming || slot.searching || slot.translating) return false;
		// Captured before setScope: a scope change resets the slot's turn state.
		slot.userPrompt = '';
		this.setScope(id, scope);
		this.composerOpenFor = null;
		void this.send(id, prompt);
		return true;
	}

	toggleSearch(id: string): void {
		const slot = this.getSlot(id);
		slot.searchEnabled = !slot.searchEnabled;
		viewState.chatSearchEnabled = slot.searchEnabled;
	}

	toggleScope(): void {
		viewState.chatSearchScope = viewState.chatSearchScope === 'view' ? 'library' : 'view';
	}

	/**
	 * Whether a turn should get a dedicated reasoning message: any effort that
	 * can make the model think — the Lightbulb (plain, windows, agent
	 * conclusion) or the agent's iteration/brief efforts, which only apply when
	 * the active agent exposes tools.
	 */
	private reasoningGateActive(agent: ChatAgentDefinition): boolean {
		if (viewState.chatReasoningEffort !== 'none') return true;
		if (!hasAgentTools(agent)) return false;
		return agent.iterationEffort !== 'none' || agent.briefEffort !== 'none';
	}

	selectReasoningEffort(effort: ChatReasoningEffort): void {
		viewState.chatReasoningEffort = effort;
	}

	resetSlot(id: string): void {
		const slot = this.getSlot(id);
		slot.abortController?.abort();
		slot.abortController = null;
		slot.requestEpoch++;
		slot.messages = [];
		slot.listContext = null;
		slot.fullTextCache = null;
		slot.fullTextDivisor = null;
		slot.windowStatus = null;
		slot.streamedText = '';
		slot.streamedSteps = [];
		slot.streamedArticles = [];
		slot.streaming = false;
		slot.searching = false;
		slot.error = null;
		slot.activeAssistantId = null;
		slot.targetLang = viewState.language;
		slot.translating = false;
		slot.touch();
	}

	stop(id: string): void {
		this.getSlot(id).abortController?.abort();
	}

	/** Launcher-initiated prompt (e.g. the takeaways icon). */
	consumePendingPrompt(id: string, scope: ChatScope): void {
		const prompt = viewState.pendingChatPrompt;
		if (!prompt) return;
		viewState.pendingChatPrompt = null;
		this.setScope(id, scope);
		const slot = this.getSlot(id);
		if (slot.streaming || slot.searching) return;
		void this.send(id, prompt);
	}

	/**
	 * Retrieval hook: searches the configured embedding tables with the user's
	 * message. A non-null `scope` narrows the search to that article, profile
	 * or category, so a scoped retrieval never leaks chunks from elsewhere.
	 * Best-effort; no vector store is connected yet, so it returns nothing.
	 */
	private async retrieveSources(
		slot: ChatSlot,
		query: string,
		scopeFilter: ChatScope | null
	): Promise<SearchChunkResult[]> {
		if (!slot.searchEnabled || !viewState.embeddingsServiceUp) return [];
		slot.searching = true;
		try {
			const tables = viewState.chatSearchTables
				.split(',')
				.map((t) => t.trim())
				.filter(Boolean);
			return await retrieveContextChunks({
				tables,
				query,
				articleUrl: scopeFilter?.articleUrl,
				profileId: scopeFilter?.profileId,
				category: scopeFilter?.category,
				maxResults: viewState.chatSearchMaxResults,
				maxDistance: viewState.chatSearchMaxDistance
			});
		} catch (err) {
			console.warn('[chat] embedding retrieval failed', err);
			return [];
		} finally {
			slot.searching = false;
		}
	}

	/** Raw body of the scoped article, cached for the slot's lifetime. */
	private async loadFullText(slot: ChatSlot, url: string): Promise<string | null> {
		if (slot.fullTextCache?.url === url) return slot.fullTextCache.content;
		const content = await readRawContent(url);
		const body = content?.trim();
		if (!body) return null;
		slot.fullTextCache = { url, content: body };
		return body;
	}

	/** Numbered context block so the model can cite sources as `[1]`, `[2]`… */
	private buildContextBlock(sources: SearchChunkResult[]): string {
		const withText = sources.filter(
			(s) => typeof s.chunkText === 'string' && s.chunkText.trim().length > 0
		);
		if (withText.length === 0) return '';
		return withText
			.map((s, i) => `[${i + 1}] ${s.articleUrl}\n${(s.chunkText as string).trim()}`)
			.join('\n\n');
	}

	private generateId(): string {
		return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	}

	private upsertArticle(slot: ChatSlot, article: AgentArticle): void {
		const index = slot.streamedArticles.findIndex((a) => a.url === article.url);
		if (index === -1) slot.streamedArticles.push(article);
		else slot.streamedArticles[index] = article;
		slot.touch();
	}

	/** Defensive copy: the message keeps its briefs even if the slot resets. */
	private committedArticles(slot: ChatSlot): AgentArticle[] {
		return slot.streamedArticles.map((article) => ({ ...article }));
	}

	private pushToolStep(slot: ChatSlot, name: string, args: Record<string, unknown>): void {
		slot.streamedSteps.push({
			id: this.generateId(),
			name,
			args: JSON.stringify(args).slice(0, 160),
			result: '',
			done: false
		});
		slot.touch();
	}

	private finishToolStep(slot: ChatSlot, name: string, result: string): void {
		const step = [...slot.streamedSteps].reverse().find((s) => s.name === name && !s.done);
		if (step) {
			step.result = result;
			step.done = true;
		}
		slot.touch();
	}

	/**
	 * Translator session: one user message in, its translation out. No
	 * retrieval, no agent loop, no reasoning — the assistant bubble carries
	 * the translated text verbatim and nothing else.
	 */
	private async translateTurn(
		id: string,
		slot: ChatSlot,
		text: string,
		epoch: number
	): Promise<void> {
		const targetLang = slot.targetLang;
		slot.abortController = new AbortController();
		const signal = slot.abortController.signal;
		slot.translating = true;
		slot.touch();
		const entryId = `chat-translate:${id}`;
		loadingStore.start(entryId, {
			source: 'frontend',
			module: 'inference',
			label: `Translate → ${LANG_NAMES[targetLang] ?? targetLang}`,
			message: 'Translating…'
		});
		try {
			const translation = await translateText(text, targetLang, { signal });
			// A reset while the call was in flight owns the transcript again.
			if (epoch !== slot.requestEpoch) {
				loadingStore.remove(entryId);
				return;
			}
			slot.messages.push({
				id: this.generateId(),
				role: 'assistant',
				content: translation,
				done: true
			});
			loadingStore.finish(entryId);
			slot.touch();
		} catch (err) {
			if (epoch !== slot.requestEpoch) {
				// Cleared while translating: this run no longer owns the float entry.
				loadingStore.remove(entryId);
				return;
			}
			if (err instanceof DOMException && err.name === 'AbortError') {
				loadingStore.remove(entryId);
				return;
			}
			loadingStore.fail(entryId, err instanceof Error ? err.message : String(err));
			errorStore.report(err, {
				feature: 'inference',
				userMessage: 'Translation failed. Nothing was translated.',
				context: { language: targetLang }
			});
			slot.error = 'Translation failed. Try again or switch back to the app language.';
		} finally {
			slot.translating = false;
			slot.abortController = null;
			slot.touch();
		}
	}

	async send(id: string, prompt: string): Promise<void> {
		const slot = this.getSlot(id);
		const trimmed = prompt.trim();
		if (!trimmed || slot.streaming || slot.searching || slot.translating) return;

		// Capture before any await or navigation: once the chat route mounts,
		// the article list that launched it is gone.
		const liveList = captureCurrentArticleList();
		if (liveList) slot.listContext = liveList;
		const listContext = slot.listContext;

		// One turn reads one agent: switching agents mid-answer never mixes two
		// prompts or tool sets in the same request chain.
		const agent = cloneAgent(viewState.activeChatAgent);
		const agentTools = resolveAgentTools(agent);
		const agentHasTools = hasAgentTools(agent);

		const epoch = slot.requestEpoch;
		const activeScope =
			viewState.chatSearchScope === 'view' && slot.scope && slot.scope.kind !== 'library'
				? slot.scope
				: null;
		// A body carried locally by the scope (article file or inline text)
		// replaces chunk retrieval; inline text never needs the embeddings
		// service to be up.
		const scopeCarriesBody = activeScope?.kind === 'article' || activeScope?.kind === 'text';
		const scopeFilter =
			slot.searchEnabled && (viewState.embeddingsServiceUp || scopeCarriesBody)
				? activeScope
				: null;
		const fullTextUrl = scopeFilter?.kind === 'article' ? scopeFilter.articleUrl : undefined;
		const inlineText = scopeFilter?.kind === 'text' ? scopeFilter.text : undefined;
		// Divisor memory is keyed by the body source: url for articles, a fixed
		// slot for inline text so the next clipboard turn reuses the fit.
		const bodyKey = fullTextUrl ?? (inlineText?.trim() ? 'inline' : undefined);
		let sources: SearchChunkResult[] = [];
		let rawBody: string | null = null;

		// The user's bubble goes in before retrieval: a scoped search can take
		// seconds, and during it the prompt must not sit in limbo.
		const userMsg: ChatMessage = {
			id: this.generateId(),
			role: 'user',
			content: trimmed,
			done: true
		};
		slot.messages.push(userMsg);

		// A language other than app's turns the session into a translator:
		// the turn is the translation itself, never a conversational answer.
		if (slot.targetLang !== viewState.language) {
			await this.translateTurn(id, slot, trimmed, epoch);
			return;
		}

		if (inlineText) {
			rawBody = inlineText.trim() || null;
		} else if (fullTextUrl) {
			rawBody = await this.loadFullText(slot, fullTextUrl);
			if (rawBody === null) sources = await this.retrieveSources(slot, trimmed, scopeFilter);
		} else {
			sources = await this.retrieveSources(slot, trimmed, scopeFilter);
		}

		if (epoch !== slot.requestEpoch) return; // cleared while retrieving

		// A dedicated reasoning message sits between the user bubble and the
		// assistant one, holding one panel per reasoning trace in arrival
		// order. Eager when any reasoning effort is on; dropped at finish if
		// the model never produced a token.
		let reasoningMessage: ChatMessage | null = null;
		if (this.reasoningGateActive(agent)) {
			slot.messages.push({
				id: this.generateId(),
				role: 'reasoning',
				content: '',
				done: false,
				segments: []
			});
			// Read back through the reactive array so mutations are tracked.
			reasoningMessage = slot.messages[slot.messages.length - 1];
		}

		const assistantId = this.generateId();
		slot.messages.push({
			id: assistantId,
			role: 'assistant',
			content: '',
			done: false,
			sources,
			scopeMiss:
				scopeFilter && !rawBody && sources.length === 0
					? (scopeFilter.label ?? undefined)
					: undefined
		});

		slot.streamedText = '';
		slot.streamedSteps = [];
		slot.streamedArticles = [];
		slot.windowStatus = null;
		slot.activeAssistantId = assistantId;
		slot.streaming = true;
		slot.error = null;
		slot.abortController = new AbortController();
		const signal = slot.abortController.signal;
		void ensureAudioContext();
		slot.touch();

		// Prior turns for the window path (`answerWindows` takes the question).
		const priorHistory: QuestionMessage[] = [];
		for (const m of slot.messages) {
			if (m.id === assistantId || m.id === userMsg.id) continue;
			if (m.role === 'user' || (m.role === 'assistant' && m.done)) {
				priorHistory.push({ role: m.role, content: m.content });
			}
		}

		// A conversation launched with its own system prompt (clipboard
		// explainer) keeps it for every turn; otherwise the active agent's
		// prompt applies: the scope is a one-off, the agent is the mode.
		const systemPrompt = slot.scope?.systemPrompt?.trim() || resolveAgentSystemPrompt(agent);

		const historyForApi: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
			{
				role: 'system',
				content: systemPrompt
			}
		];
		for (const m of slot.messages) {
			if (m.id === assistantId) break;
			if (m.role === 'user' || (m.role === 'assistant' && m.done)) {
				historyForApi.push({ role: m.role, content: m.content });
			}
		}

		const contextBlock = this.buildContextBlock(sources);
		if (contextBlock) {
			const lastIdx = historyForApi.length - 1;
			if (lastIdx >= 0 && historyForApi[lastIdx].role === 'user') {
				historyForApi[lastIdx].content =
					`Relevant context retrieved from the user's library (use it when relevant, cite as [1], [2]…; ignore it if it does not help):\n${contextBlock}\n\nQuestion:\n${historyForApi[lastIdx].content}`;
			}
		}

		const request: LlamaChatCompletionsRequest = {
			model: 'llama-server',
			messages: historyForApi,
			temperature: agent.sampling.temperature,
			max_completion_tokens: agent.sampling.maxTokens,
			top_p: agent.sampling.topP,
			frequency_penalty: agent.sampling.frequencyPenalty,
			presence_penalty: agent.sampling.presencePenalty,
			reasoning_effort: viewState.chatReasoningEffort
		};

		const tagSplitter = createReasoningTagSplitter();
		let sawReasoningContent = false;

		const reasoningCollector = reasoningMessage
			? new ReasoningSegmentCollector(reasoningMessage, () => this.generateId())
			: null;
		// Each closed trace gets one heading. Requests are chained because the
		// local llama-server handles a single generation at a time.
		const titledSegments = new WeakSet<ReasoningSegment>();
		let titleQueue = Promise.resolve();
		const queueReasoningTitle = (segment: ReasoningSegment): void => {
			if (!reasoningCollector || !segment.text.trim() || titledSegments.has(segment)) return;
			titledSegments.add(segment);
			if (epoch !== slot.requestEpoch || signal.aborted) return;
			titleQueue = titleQueue.then(async () => {
				if (epoch !== slot.requestEpoch || signal.aborted) return;
				try {
					const title = await generateReasoningTitle({
						text: segment.text,
						question: trimmed,
						signal
					});
					if (title && epoch === slot.requestEpoch && !signal.aborted) {
						reasoningCollector.setTitle(segment, title);
						slot.touch();
					}
				} catch {
					// Best effort: the panel keeps its technical label.
				}
			});
		};
		// Sequential streams (plain trace, iterations, window parts, the
		// conclusion) never overlap each other, so each new one closes the
		// previous. Brief reasoning runs concurrently and closes on its own
		// completion event.
		let sequentialSegment: ReasoningSegment | null = null;
		const appendReasoning = (token: string, label?: string): void => {
			if (!reasoningCollector || !token) return;
			const segment = reasoningCollector.open(label);
			if (sequentialSegment && sequentialSegment !== segment) {
				sequentialSegment.streaming = false;
				queueReasoningTitle(sequentialSegment);
			}
			sequentialSegment = segment;
			reasoningCollector.append(segment, token);
			slot.touch();
		};
		// Holds segment refs only (never rendered directly), so a plain record
		// avoids SvelteMap's reactivity overhead.
		const briefSegments: Record<string, ReasoningSegment> = {};
		const appendBriefReasoning = (url: string, token: string): void => {
			if (!reasoningCollector || !token) return;
			let segment = briefSegments[url];
			if (!segment) {
				const article = slot.streamedArticles.find((a) => a.url === url);
				segment = reasoningCollector.open(`brief — ${article?.title ?? url}`);
				briefSegments[url] = segment;
			}
			reasoningCollector.append(segment, token);
			slot.touch();
		};
		const closeBriefSegment = (url: string): void => {
			const segment = briefSegments[url];
			if (segment) {
				reasoningCollector?.close(segment);
				queueReasoningTitle(segment);
				delete briefSegments[url];
			}
		};

		const onToken = (token: string) => {
			const parts = tagSplitter.feed(token);
			if (parts.reasoning) appendReasoning(parts.reasoning);
			if (parts.content) slot.streamedText += parts.content;
			slot.touch();
		};
		const onReasoningToken = (token: string) => {
			sawReasoningContent = true;
			appendReasoning(token);
			slot.touch();
		};
		const finish = (extra: Partial<ChatMessage> = {}, speak = true) => {
			if (reasoningMessage && reasoningCollector) {
				reasoningCollector.closeAll();
				for (const segment of reasoningMessage.segments ?? []) queueReasoningTitle(segment);
				if (reasoningCollector.hasContent()) {
					reasoningMessage.done = true;
				} else {
					const reasoningIdx = slot.messages.findIndex((m) => m.id === reasoningMessage.id);
					if (reasoningIdx !== -1) slot.messages.splice(reasoningIdx, 1);
				}
			}
			const idx = slot.messages.findIndex((m) => m.id === assistantId);
			if (idx === -1) return;
			slot.messages[idx] = { ...slot.messages[idx], ...extra };
			if (speak && viewState.autoSpeechEnabled && slot.streamedText.trim()) {
				void ensureAudioContext();
				void ttsState.generateFromClipboard(slot.streamedText);
			}
			slot.touch();
		};

		try {
			if (bodyKey && rawBody) {
				const result = await answerWindows(rawBody, trimmed, {
					startDivisor:
						slot.fullTextDivisor?.key === bodyKey ? slot.fullTextDivisor.divisor : undefined,
					systemPrompt,
					history: priorHistory,
					signal,
					onAttempt: (total) => (slot.windowStatus = `reading part 1/${total}`),
					onWindow: (index, total) => {
						slot.windowStatus =
							index + 1 < total ? `reading part ${index + 2}/${total}` : 'merging partial answers…';
					},
					onToken,
					onReasoningToken,
					onWindowReasoning: (index, total, token) =>
						appendReasoning(token, `part ${index + 1}/${total}`)
				});
				slot.fullTextDivisor = { key: bodyKey, divisor: result.divisor };
				if (!slot.streamedText.trim()) slot.streamedText = result.answer;
				finish({
					content: slot.streamedText,
					done: true
				});
			} else if (agentHasTools) {
				const result = await runAgentLoop({
					messages: historyForApi,
					systemPrompt: '',
					tools: agentTools,
					toolChoice: agent.toolChoice,
					maxIterations: agent.maxIterations,
					minToolCalls: agent.minToolCalls,
					iterationReasoningEffort: agent.iterationEffort,
					briefReasoningEffort: agent.briefEffort,
					conclusionReasoningEffort: viewState.chatReasoningEffort,
					conclude: true,
					briefBodyCapChars: agent.briefBodyCapChars,
					searchKnobs: agent.searchKnobs,
					currentList: listContext,
					signal,
					onConclusionToken: onToken,
					onConclusionReasoningToken: onReasoningToken,
					onReasoningToken: (token, iteration) =>
						appendReasoning(token, `iteration ${iteration + 1}`),
					onBriefReasoning: (url, token) => appendBriefReasoning(url, token),
					onToolCall: (name, args) => this.pushToolStep(slot, name, args),
					onToolResult: (name, text) => this.finishToolStep(slot, name, text),
					onSource: (source) => {
						if (!slot.streamedArticles.some((a) => a.url === source.url)) {
							this.upsertArticle(slot, { ...source, brief: null });
						}
					},
					onArticleBrief: (article) => {
						this.upsertArticle(slot, article);
						closeBriefSegment(article.url);
					}
				});
				if (!slot.streamedText.trim()) slot.streamedText = result.finalText;
				finish({
					content: slot.streamedText,
					done: true,
					steps: slot.streamedSteps,
					articleBriefs: this.committedArticles(slot)
				});
			} else {
				const response = await chatCompletions(request, {
					signal,
					onToken,
					onReasoningToken
				});

				const finalText = response.choices?.[0]?.message?.content;
				if (typeof finalText === 'string' && finalText) {
					const parts = splitThoughtTags(finalText);
					if (parts.content.trim()) slot.streamedText = parts.content;
					if (parts.reasoning && !sawReasoningContent) {
						appendReasoning(parts.reasoning);
					}
				}
				finish({
					content: slot.streamedText,
					done: true
				});
			}
		} catch (err) {
			// A reset while the request was failing already replaced this slot's
			// conversation: the error belongs to the discarded one.
			if (epoch !== slot.requestEpoch) return;
			if (err instanceof DOMException && err.name === 'AbortError') {
				finish(
					{
						content: slot.streamedText,
						done: true,
						steps: slot.streamedSteps,
						articleBriefs: this.committedArticles(slot)
					},
					false
				);
				return;
			}
			slot.error = err instanceof Error ? err.message : 'Unknown error occurred';
			finish({
				done: true,
				steps: slot.streamedSteps,
				articleBriefs: this.committedArticles(slot)
			});
		} finally {
			slot.streaming = false;
			slot.windowStatus = null;
			slot.activeAssistantId = null;
			slot.abortController = null;
			slot.touch();
		}
	}
}

export const chatState = new ChatState();
