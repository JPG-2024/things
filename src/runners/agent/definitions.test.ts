import { describe, expect, test } from 'bun:test';
import {
	AGENT_SAMPLING_DEFAULTS,
	DEFAULT_AGENT_SYSTEM_PROMPT,
	DEFAULT_CHAT_AGENTS,
	FALLBACK_CHAT_AGENT,
	PLAIN_CHAT_AGENT,
	RESEARCH_CHAT_AGENT,
	cloneAgent,
	createChatAgent,
	hasAgentTools,
	normalizeChatAgents,
	resolveActiveAgentId,
	resolveAgentSystemPrompt,
	resolveAgentTools
} from './definitions';
import { AGENT_DEFAULT_SYSTEM_PROMPT } from './loop';
import { AGENT_SEARCH_KNOB_DEFAULTS } from './tools';

describe('seeded agents', () => {
	test('ship a plain chat agent and a research agent', () => {
		expect(DEFAULT_CHAT_AGENTS.map((agent) => agent.id)).toEqual(['chat', 'research']);
		expect(hasAgentTools(PLAIN_CHAT_AGENT)).toBe(false);
		expect(PLAIN_CHAT_AGENT.toolNames).toEqual([]);
		expect(RESEARCH_CHAT_AGENT.toolNames).toEqual([
			'search_raw_content',
			'read_raw_content',
			'extract_web_links',
			'read_web_page',
			'list_current_articles',
			'download_tracks'
		]);
	});

	test('the runtime fallback never enables tools', () => {
		expect(FALLBACK_CHAT_AGENT.id).toBe('chat');
		expect(hasAgentTools(FALLBACK_CHAT_AGENT)).toBe(false);
	});

	test('carry complete sampling and search knobs', () => {
		for (const agent of DEFAULT_CHAT_AGENTS) {
			expect(agent.sampling).toEqual(AGENT_SAMPLING_DEFAULTS);
			expect(agent.searchKnobs).toEqual(AGENT_SEARCH_KNOB_DEFAULTS);
		}
	});

	test('cloneAgent does not share mutable nested objects', () => {
		const copy = cloneAgent(RESEARCH_CHAT_AGENT);
		expect(copy).not.toBe(RESEARCH_CHAT_AGENT);
		expect(copy.toolNames).not.toBe(RESEARCH_CHAT_AGENT.toolNames);
		expect(copy.sampling).not.toBe(RESEARCH_CHAT_AGENT.sampling);
		expect(copy.searchKnobs).not.toBe(RESEARCH_CHAT_AGENT.searchKnobs);
		expect(copy).toEqual(RESEARCH_CHAT_AGENT);
	});
});

describe('resolveAgentTools', () => {
	test('returns exactly the tools the agent names', () => {
		const tools = resolveAgentTools({
			...cloneAgent(RESEARCH_CHAT_AGENT),
			toolNames: ['search_raw_content', 'read_raw_content']
		});
		expect(Object.keys(tools).sort()).toEqual(['read_raw_content', 'search_raw_content']);
		expect(tools.search_raw_content.summary.length).toBeGreaterThan(0);
	});

	test('drops names that no longer exist', () => {
		const tools = resolveAgentTools({
			...cloneAgent(RESEARCH_CHAT_AGENT),
			toolNames: ['search_raw_content', 'gone_tool']
		});
		expect(Object.keys(tools)).toEqual(['search_raw_content']);
	});

	test('a plain agent resolves to no tools', () => {
		expect(resolveAgentTools(PLAIN_CHAT_AGENT)).toEqual({});
	});
});

describe('resolveAgentSystemPrompt', () => {
	test('a custom prompt wins', () => {
		expect(
			resolveAgentSystemPrompt({ ...cloneAgent(PLAIN_CHAT_AGENT), systemPrompt: 'Custom' })
		).toBe('Custom');
	});

	test('an empty field falls back by agent kind', () => {
		expect(resolveAgentSystemPrompt({ ...cloneAgent(PLAIN_CHAT_AGENT), systemPrompt: '  ' })).toBe(
			DEFAULT_AGENT_SYSTEM_PROMPT
		);
		expect(resolveAgentSystemPrompt({ ...cloneAgent(RESEARCH_CHAT_AGENT), systemPrompt: '' })).toBe(
			AGENT_DEFAULT_SYSTEM_PROMPT
		);
	});
});

describe('createChatAgent', () => {
	test('derives a slug id and starts without tools', () => {
		const agent = createChatAgent('My Reader');
		expect(agent.id).toBe('my-reader');
		expect(agent.name).toBe('My Reader');
		expect(agent.toolNames).toEqual([]);
		expect(hasAgentTools(agent)).toBe(false);
	});

	test('avoids id collisions', () => {
		expect(createChatAgent('Research', ['research']).id).toBe('research-2');
		expect(createChatAgent('Research', ['research', 'research-2']).id).toBe('research-3');
	});

	test('falls back to a usable id and name', () => {
		const agent = createChatAgent('   ');
		expect(agent.id).toBe('agent');
		expect(agent.name).toBe('New agent');
	});
});

describe('normalizeChatAgents', () => {
	test('seeds the defaults when nothing usable was persisted', () => {
		expect(normalizeChatAgents(undefined).map((agent) => agent.id)).toEqual(['chat', 'research']);
		expect(normalizeChatAgents([]).map((agent) => agent.id)).toEqual(['chat', 'research']);
		expect(normalizeChatAgents('nope').map((agent) => agent.id)).toEqual(['chat', 'research']);
	});

	test('discards entries without an id and duplicate ids', () => {
		const agents = normalizeChatAgents([
			{ name: 'No id' },
			{ id: 'a', name: 'A' },
			{ id: 'a', name: 'Duplicated' },
			{ id: 'b' }
		]);
		expect(agents.map((agent) => agent.id)).toEqual(['a', 'b']);
		expect(agents[1].name).toBe('b');
	});

	test('drops unknown tools and forces auto without any', () => {
		const [agent] = normalizeChatAgents([
			{
				id: 'x',
				name: 'X',
				toolNames: ['read_web_page', 'gone'],
				toolChoice: 'required',
				minToolCalls: 4
			}
		]);
		expect(agent.toolNames).toEqual(['read_web_page']);
		expect(agent.toolChoice).toBe('required');

		const [plain] = normalizeChatAgents([
			{ id: 'plain', name: 'Plain', toolNames: [], toolChoice: 'required', minToolCalls: 3 }
		]);
		expect(plain.toolChoice).toBe('auto');
		expect(plain.minToolCalls).toBe(0);
	});

	test('clamps loop, search and sampling ranges', () => {
		const [agent] = normalizeChatAgents([
			{
				id: 'x',
				name: 'X',
				toolNames: ['search_raw_content'],
				maxIterations: 99,
				minToolCalls: -3,
				briefBodyCapChars: 1,
				iterationEffort: 'extreme',
				searchKnobs: { resultCap: 1000, contextChars: 0 },
				sampling: { temperature: 5, maxTokens: 3, topP: -1, frequencyPenalty: 9 }
			}
		]);
		expect(agent.maxIterations).toBe(20);
		expect(agent.minToolCalls).toBe(0);
		expect(agent.briefBodyCapChars).toBe(300);
		expect(agent.iterationEffort).toBe('none');
		expect(agent.briefEffort).toBe('none');
		expect(agent.searchKnobs.resultCap).toBe(50);
		expect(agent.searchKnobs.contextChars).toBe(20);
		expect(agent.searchKnobs.snippetCapChars).toBe(AGENT_SEARCH_KNOB_DEFAULTS.snippetCapChars);
		expect(agent.sampling.temperature).toBe(2);
		expect(agent.sampling.maxTokens).toBe(100);
		expect(agent.sampling.topP).toBe(0);
		expect(agent.sampling.frequencyPenalty).toBe(2);
		expect(agent.sampling.presencePenalty).toBe(AGENT_SAMPLING_DEFAULTS.presencePenalty);
	});

	test('keeps a valid prompt and effort', () => {
		const [agent] = normalizeChatAgents([
			{ id: 'x', name: 'X', systemPrompt: 'Be brief', briefEffort: 'high' }
		]);
		expect(agent.systemPrompt).toBe('Be brief');
		expect(agent.briefEffort).toBe('high');
	});
});

describe('resolveActiveAgentId', () => {
	test('keeps a persisted id that still exists', () => {
		expect(resolveActiveAgentId(DEFAULT_CHAT_AGENTS, 'research')).toBe('research');
	});

	test('falls back to a tool-less agent before the first one', () => {
		expect(resolveActiveAgentId(DEFAULT_CHAT_AGENTS, 'deleted')).toBe('chat');
		expect(resolveActiveAgentId([RESEARCH_CHAT_AGENT], 'deleted')).toBe('research');
	});

	test('never returns an id that is not in the list', () => {
		const id = resolveActiveAgentId([], 'ghost');
		expect(id).toBe(FALLBACK_CHAT_AGENT.id);
	});
});
