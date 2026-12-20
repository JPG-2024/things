/**
 * Chat agent definitions: the configuration bundle every conversation mode
 * reads. The active agent decides the system prompt, the sampling params and
 * whether the turn runs the agent loop at all (an agent with no tools is plain
 * chat). Pure data plus helpers: no store state, no Tauri calls.
 *
 * `ChatReasoningEffort` is imported type-only so `viewStore` can own the agent
 * list at runtime without a module cycle.
 */
import type { ChatReasoningEffort } from '@/stores/viewStore.svelte';
import { AGENT_DEFAULT_SYSTEM_PROMPT } from './loop';
import {
	AGENT_SEARCH_KNOB_DEFAULTS,
	AGENT_TOOLS,
	type AgentSearchKnobs,
	type AgentTool
} from './tools';

export interface AgentSampling {
	temperature: number;
	maxTokens: number;
	topP: number;
	frequencyPenalty: number;
	presencePenalty: number;
}

export type AgentToolChoice = 'auto' | 'required';

export interface ChatAgentDefinition {
	id: string;
	name: string;
	systemPrompt: string;
	toolNames: string[];
	toolChoice: AgentToolChoice;
	maxIterations: number;
	minToolCalls: number;
	iterationEffort: ChatReasoningEffort;
	briefEffort: ChatReasoningEffort;
	briefBodyCapChars: number;
	searchKnobs: AgentSearchKnobs;
	sampling: AgentSampling;
}

export const AGENT_SAMPLING_DEFAULTS: AgentSampling = {
	temperature: 1,
	maxTokens: 5000,
	topP: 1,
	frequencyPenalty: 0,
	presencePenalty: 0
};

/** Ranges shared by the editor fields and the load-time normalizer. */
export const AGENT_SAMPLING_RANGES: Record<keyof AgentSampling, [number, number]> = {
	temperature: [0, 2],
	maxTokens: [100, 16000],
	topP: [0, 1],
	frequencyPenalty: [-2, 2],
	presencePenalty: [-2, 2]
};

export const AGENT_SEARCH_KNOB_RANGES: Record<keyof AgentSearchKnobs, [number, number]> = {
	contextChars: [20, 500],
	snippetCapChars: [100, 2000],
	resultCap: [1, 50],
	linksResultCap: [1, 100],
	readBodyCapChars: [1000, 50000],
	currentListCap: [1, 200]
};

export const AGENT_LOOP_RANGES: Record<
	'maxIterations' | 'minToolCalls' | 'briefBodyCapChars',
	[number, number]
> = {
	maxIterations: [1, 20],
	minToolCalls: [0, 10],
	briefBodyCapChars: [300, 50000]
};

/** Built-in prompt of a plain conversation: what a cleared field means. */
export const DEFAULT_AGENT_SYSTEM_PROMPT = `You are a concise conversational assistant.

Rules:
	- Never acknowledge the request with phrases like: "Sure" "Of course" "Here's what you asked for" "I'd be happy to" "Certainly".
	- Do not apologize unless necessary.
	- Do not add introductions or conclusions.
	- if user ask for code or commands, give codeblocks examples
	`;

const RESEARCH_TOOL_NAMES = [
	'search_raw_content',
	'read_raw_content',
	'extract_web_links',
	'read_web_page',
	'list_current_articles',
	'download_tracks'
];

/**
 * The tool-less agent: selecting it is how a turn stays out of the loop. It is
 * the seed of a fresh install and the runtime fallback, so an empty agent list
 * can never enable tools by accident.
 */
export const PLAIN_CHAT_AGENT: ChatAgentDefinition = {
	id: 'chat',
	name: 'Chat',
	systemPrompt: DEFAULT_AGENT_SYSTEM_PROMPT,
	toolNames: [],
	toolChoice: 'auto',
	maxIterations: 8,
	minToolCalls: 0,
	iterationEffort: 'none',
	briefEffort: 'none',
	briefBodyCapChars: 3000,
	searchKnobs: AGENT_SEARCH_KNOB_DEFAULTS,
	sampling: AGENT_SAMPLING_DEFAULTS
};

export const RESEARCH_CHAT_AGENT: ChatAgentDefinition = {
	id: 'research',
	name: 'Research',
	// The loop's own prompt teaches the tools; the seed carries it explicitly so
	// it stays editable per agent.
	systemPrompt: AGENT_DEFAULT_SYSTEM_PROMPT,
	toolNames: [...RESEARCH_TOOL_NAMES],
	toolChoice: 'auto',
	maxIterations: 8,
	minToolCalls: 0,
	iterationEffort: 'none',
	briefEffort: 'none',
	briefBodyCapChars: 3000,
	searchKnobs: AGENT_SEARCH_KNOB_DEFAULTS,
	sampling: AGENT_SAMPLING_DEFAULTS
};

/** Fresh-install list, in picker order. */
export const DEFAULT_CHAT_AGENTS: ChatAgentDefinition[] = [PLAIN_CHAT_AGENT, RESEARCH_CHAT_AGENT];

/** Runtime fallback: a dangling id or an empty list must never enable tools. */
export const FALLBACK_CHAT_AGENT = PLAIN_CHAT_AGENT;

const AGENT_EFFORTS: ChatReasoningEffort[] = ['none', 'low', 'medium', 'high'];
const AGENT_TOOL_CHOICES: AgentToolChoice[] = ['auto', 'required'];
const AGENT_TOOL_NAMES = Object.keys(AGENT_TOOLS);

/** Deep copy, so seeded defaults never share mutable objects with the store. */
export function cloneAgent(agent: ChatAgentDefinition): ChatAgentDefinition {
	return {
		...agent,
		toolNames: [...agent.toolNames],
		searchKnobs: { ...agent.searchKnobs },
		sampling: { ...agent.sampling }
	};
}

/** The tools an agent exposes, filtered to the ones that still exist. */
export function resolveAgentTools(agent: ChatAgentDefinition): Record<string, AgentTool> {
	const resolved: Record<string, AgentTool> = {};
	for (const name of agent.toolNames) {
		const tool = AGENT_TOOLS[name];
		if (tool) resolved[name] = tool;
	}
	return resolved;
}

/** Whether a turn with this agent runs the loop instead of a single completion. */
export function hasAgentTools(agent: ChatAgentDefinition): boolean {
	return agent.toolNames.some((name) => name in AGENT_TOOLS);
}

/**
 * The system prompt to send. An empty field falls back to the built-in of the
 * agent's kind: the tool policy for tool agents, the conversational one for
 * plain chat.
 */
export function resolveAgentSystemPrompt(agent: ChatAgentDefinition): string {
	const custom = agent.systemPrompt.trim();
	if (custom) return custom;
	return hasAgentTools(agent) ? AGENT_DEFAULT_SYSTEM_PROMPT : DEFAULT_AGENT_SYSTEM_PROMPT;
}

function slugifyAgentName(name: string): string {
	const base = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return base || 'agent';
}

/**
 * A new agent starts as plain chat: enabling tools is an explicit edit of the
 * Tools pane, never a side effect of creating one.
 */
export function createChatAgent(
	name: string,
	existingIds: Iterable<string> = []
): ChatAgentDefinition {
	const taken = new Set(existingIds);
	const base = slugifyAgentName(name);
	let id = base;
	for (let suffix = 2; taken.has(id); suffix++) id = `${base}-${suffix}`;
	return { ...cloneAgent(PLAIN_CHAT_AGENT), id, name: name.trim() || 'New agent' };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clampNumber(
	value: unknown,
	fallback: number,
	[min, max]: [number, number],
	integer: boolean
): number {
	const parsed = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
	const clamped = Math.min(max, Math.max(min, parsed));
	return integer ? Math.trunc(clamped) : clamped;
}

function normalizeToolNames(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const names: string[] = [];
	for (const entry of raw) {
		if (typeof entry !== 'string') continue;
		const name = entry.trim();
		if (!AGENT_TOOL_NAMES.includes(name) || names.includes(name)) continue;
		names.push(name);
	}
	return names;
}

function normalizeSearchKnobs(raw: unknown): AgentSearchKnobs {
	const source = isPlainObject(raw) ? raw : {};
	return {
		contextChars: clampNumber(
			source.contextChars,
			AGENT_SEARCH_KNOB_DEFAULTS.contextChars,
			AGENT_SEARCH_KNOB_RANGES.contextChars,
			true
		),
		snippetCapChars: clampNumber(
			source.snippetCapChars,
			AGENT_SEARCH_KNOB_DEFAULTS.snippetCapChars,
			AGENT_SEARCH_KNOB_RANGES.snippetCapChars,
			true
		),
		resultCap: clampNumber(
			source.resultCap,
			AGENT_SEARCH_KNOB_DEFAULTS.resultCap,
			AGENT_SEARCH_KNOB_RANGES.resultCap,
			true
		),
		readBodyCapChars: clampNumber(
			source.readBodyCapChars,
			AGENT_SEARCH_KNOB_DEFAULTS.readBodyCapChars,
			AGENT_SEARCH_KNOB_RANGES.readBodyCapChars,
			true
		),
		linksResultCap: clampNumber(
			source.linksResultCap,
			AGENT_SEARCH_KNOB_DEFAULTS.linksResultCap,
			AGENT_SEARCH_KNOB_RANGES.linksResultCap,
			true
		),
		currentListCap: clampNumber(
			source.currentListCap,
			AGENT_SEARCH_KNOB_DEFAULTS.currentListCap,
			AGENT_SEARCH_KNOB_RANGES.currentListCap,
			true
		)
	};
}

function normalizeSampling(raw: unknown): AgentSampling {
	const source = isPlainObject(raw) ? raw : {};
	return {
		temperature: clampNumber(
			source.temperature,
			AGENT_SAMPLING_DEFAULTS.temperature,
			AGENT_SAMPLING_RANGES.temperature,
			false
		),
		maxTokens: clampNumber(
			source.maxTokens,
			AGENT_SAMPLING_DEFAULTS.maxTokens,
			AGENT_SAMPLING_RANGES.maxTokens,
			true
		),
		topP: clampNumber(source.topP, AGENT_SAMPLING_DEFAULTS.topP, AGENT_SAMPLING_RANGES.topP, false),
		frequencyPenalty: clampNumber(
			source.frequencyPenalty,
			AGENT_SAMPLING_DEFAULTS.frequencyPenalty,
			AGENT_SAMPLING_RANGES.frequencyPenalty,
			false
		),
		presencePenalty: clampNumber(
			source.presencePenalty,
			AGENT_SAMPLING_DEFAULTS.presencePenalty,
			AGENT_SAMPLING_RANGES.presencePenalty,
			false
		)
	};
}

function normalizeEffort(raw: unknown): ChatReasoningEffort {
	return AGENT_EFFORTS.includes(raw as ChatReasoningEffort) ? (raw as ChatReasoningEffort) : 'none';
}

/** One entry, or `null` when it has no usable identity. */
function normalizeAgent(raw: unknown): ChatAgentDefinition | null {
	if (!isPlainObject(raw)) return null;
	const id = typeof raw.id === 'string' ? raw.id.trim() : '';
	if (!id) return null;
	const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id;
	const toolNames = normalizeToolNames(raw.toolNames);
	const hasTools = toolNames.length > 0;
	return {
		id,
		name,
		systemPrompt: typeof raw.systemPrompt === 'string' ? raw.systemPrompt : '',
		toolNames,
		toolChoice:
			hasTools && AGENT_TOOL_CHOICES.includes(raw.toolChoice as AgentToolChoice)
				? (raw.toolChoice as AgentToolChoice)
				: 'auto',
		maxIterations: clampNumber(
			raw.maxIterations,
			RESEARCH_CHAT_AGENT.maxIterations,
			AGENT_LOOP_RANGES.maxIterations,
			true
		),
		minToolCalls: hasTools
			? clampNumber(raw.minToolCalls, 0, AGENT_LOOP_RANGES.minToolCalls, true)
			: 0,
		iterationEffort: normalizeEffort(raw.iterationEffort),
		briefEffort: normalizeEffort(raw.briefEffort),
		briefBodyCapChars: clampNumber(
			raw.briefBodyCapChars,
			RESEARCH_CHAT_AGENT.briefBodyCapChars,
			AGENT_LOOP_RANGES.briefBodyCapChars,
			true
		),
		searchKnobs: normalizeSearchKnobs(raw.searchKnobs),
		sampling: normalizeSampling(raw.sampling)
	};
}

/**
 * Stored agents, made safe for the runtime: unknown tools dropped, ranges
 * clamped, `required` impossible without tools, and the built-in pair seeded
 * when nothing usable was persisted.
 */
export function normalizeChatAgents(raw: unknown): ChatAgentDefinition[] {
	const agents: ChatAgentDefinition[] = [];
	const seen = new Set<string>();
	if (Array.isArray(raw)) {
		for (const entry of raw) {
			const agent = normalizeAgent(entry);
			if (!agent || seen.has(agent.id)) continue;
			seen.add(agent.id);
			agents.push(agent);
		}
	}
	return agents.length > 0 ? agents : DEFAULT_CHAT_AGENTS.map(cloneAgent);
}

/**
 * The id a store should activate: the requested one when it still exists, the
 * first tool-less agent otherwise, and only then the first agent of the list.
 */
export function resolveActiveAgentId(agents: ChatAgentDefinition[], requestedId: unknown): string {
	const requested = typeof requestedId === 'string' ? requestedId.trim() : '';
	const found = agents.find((agent) => agent.id === requested);
	if (found) return found.id;
	const plain = agents.find((agent) => !hasAgentTools(agent));
	return (plain ?? agents[0] ?? FALLBACK_CHAT_AGENT).id;
}
