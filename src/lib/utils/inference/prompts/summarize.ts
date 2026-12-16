/**
 * Default texts of the window/final summariser. They seed the prompt store
 * (`@/stores/promptStore.svelte`) and are what a run falls back to whenever
 * the stored value for a key is empty.
 *
 * No language instruction lives here: `chatCompletions` appends
 * `Respond in <language>.` to the last user message for every provider.
 */
export const RECURSIVE_SUMMARY_SYSTEM_MESSAGE =
	'You are a professional content summarizer. Write a concise and clear summary, only summary. no titles.';

export const RECURSIVE_SUMMARY_USER_MESSAGE =
	'Summarize this section concisely, only summary. no titles, no markdown.';

export const RECURSIVE_SUMMARY_FINAL_USER_MESSAGE =
	'Synthesize the following partial summaries into one concise markdown summary of the whole article. Do not concatenate or repeat them. no title.';

export const ENTITY_EXTRACTION_SYSTEM_MESSAGE =
	'You extract named entities from article summaries. Return only entities explicitly present in the text, with no explanations.';

export const ENTITY_EXTRACTION_USER_MESSAGE =
	'Extract the relevant named entities mentioned across these article summaries. Classify each as PER (person), ORG (organization), LOC (location) or MISC (other proper noun), and return each entity once.';

export const CHAPTER_SUMMARY_SYSTEM_MESSAGE =
	"You are a professional content summarizer. Write a brief and concise summary of the video chapter, only summary. no titles. Use bold (**) to emphasize the most relevant keywords, don't abuse.";

export const CHAPTER_SUMMARY_USER_MESSAGE =
	'Summarize this video chapter briefly, only summary. no titles, no markdown except bold (**) for keywords';
