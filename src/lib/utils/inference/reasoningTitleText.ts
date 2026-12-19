/**
 * Pure text shaping for the chat's reasoning-title task. Kept free of stores
 * and inference so it can be tested on its own.
 */
import { parseTitleText } from '@/lib/utils/inference/finalResponse';

export type ReasoningTitleLanguage = 'en' | 'es' | 'fr' | 'de' | 'pt' | 'it' | 'ja';

/** Added in code so the heading stays consistent even if the prompt is edited. */
const TITLE_PREFIX: Record<ReasoningTitleLanguage, string> = {
	en: 'Thinking about ',
	es: 'Pensando ',
	fr: 'En réfléchissant à ',
	de: 'Überlegungen zu ',
	pt: 'Pensando em ',
	it: 'Pensando a ',
	ja: '検討中：'
};

const MAX_TOPIC_WORDS = 8;
const HEAD_CHARS = 1200;
const TAIL_CHARS = 400;
const MAX_QUESTION_CHARS = 600;

/** Models often repeat the heading in their answer; strip it before composing. */
const PREFIX_PATTERN = new RegExp(
	`^(?:${[
		'thinking about',
		'pensando en',
		'pensando em',
		'pensando a',
		'en réfléchissant à',
		'überlegungen zu',
		'thinking',
		'pensando',
		'検討中'
	]
		.map((prefix) => prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
		.join('|')})\\s*[:\\-–—.,]?\\s*`,
	'i'
);

/** Keeps the start (where the intent is stated) and the end (the conclusion). */
export function clipReasoning(text: string): string {
	const trimmed = text.trim();
	if (trimmed.length <= HEAD_CHARS + TAIL_CHARS) return trimmed;
	const head = trimmed.slice(0, HEAD_CHARS).replace(/\s+\S*$/, '');
	const tail = trimmed.slice(-TAIL_CHARS).replace(/^\S*\s+/, '');
	return `${head} … ${tail}`;
}

/** The editable instruction plus the two inputs the model needs. */
export function buildReasoningTitleUserMessage(
	instruction: string,
	question: string,
	trace: string
): string {
	return `${instruction.trim()}\n\nUser question:\n${question.trim().slice(0, MAX_QUESTION_CHARS)}\n\nReasoning trace:\n${trace}`;
}

/** Sanitizes the model's topic phrase and prefixes it in the app's language. */
export function composeReasoningTitle(raw: string, language: ReasoningTitleLanguage): string {
	// Unwrap first: models often wrap the phrase in quotes or emphasis, which
	// would otherwise hide the prefix we need to drop.
	const unwrapped = parseTitleText(raw, 24);
	const topic = parseTitleText(unwrapped.replace(PREFIX_PATTERN, ''), MAX_TOPIC_WORDS);
	return topic ? `${TITLE_PREFIX[language]}${topic}` : '';
}
