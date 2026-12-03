/**
 * Default instruction for naming a finished reasoning trace. It seeds the
 * prompt store (`reasoningTitle` key) and is the fallback when that value is
 * cleared. The examples are in English on purpose: they teach the shape of the
 * answer, not its language — `chatCompletions` appends the response language.
 */
export const REASONING_TITLE_INSTRUCTION = `Name the topic of a reasoning trace in a few words.

Examples (English, for shape only — answer in the language requested at the end of this message):
Trace: "The user wants to compare two articles, so I need to find both before answering..." → "the user's intent"
Trace: "I should inspect the available endpoints and decide how the API will be structured..." → "how the API will be designed"
Trace: "Now I need to write a short brief of the article before returning it..." → "the article brief"

Return only the topic phrase (max 8 words). No "Thinking about" or "Pensando" prefix, no full sentence, no quotes, no markdown, no trailing period.`;

/** Fixed output contract; the editable instruction lives in the prompt store. */
export const REASONING_TITLE_SYSTEM_MESSAGE =
	'You write short headings. Reply with only the topic phrase: no preamble, no explanation, no quotes, no markdown, no trailing punctuation.';
