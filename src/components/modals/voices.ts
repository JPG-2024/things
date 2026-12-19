import catalog from './voices.json';

export interface PhononVoice {
	filename: string;
	name: string;
	voice_id: string;
	language: string;
	locale: string;
	gender: string | null;
	age: string | null;
	description: string;
}

/** Checkpoint catalog shipped with the app. Normally the voice_id matches the
 * stem of the .safetensors file, but locally added voices may not. */
export const phononVoiceCatalog = catalog as PhononVoice[];

function foldName(value: string): string {
	return value
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase();
}

const byId = new Map(phononVoiceCatalog.map((voice) => [voice.voice_id, voice]));
const byFoldedName = new Map(phononVoiceCatalog.map((voice) => [foldName(voice.name), voice]));

export function findPhononVoice(voiceId: string): PhononVoice | null {
	return byId.get(voiceId) ?? null;
}

export interface PhononVoiceOption {
	label: string;
	value: string;
	description: string;
	searchText: string;
	available: boolean;
	disabled: boolean;
	voice: PhononVoice | null;
}

export const DEFAULT_VOICE_VALUE = '';
const CHECKPOINT_DEFAULT_ID = 'default';

function searchTerms(voice: PhononVoice, value: string): string {
	return [
		voice.name,
		voice.voice_id,
		voice.language,
		voice.locale,
		voice.gender,
		voice.age,
		voice.description,
		value
	]
		.filter(Boolean)
		.join(' ');
}

function catalogOption(voice: PhononVoice, available: boolean): PhononVoiceOption {
	return {
		label: voice.name,
		value: voice.voice_id,
		description: voice.description,
		searchText: searchTerms(voice, voice.voice_id),
		available,
		disabled: !available,
		voice
	};
}

/**
 * Catalog plus every voice registered by the checkpoint. A file whose stem is
 * not a catalog voice_id is matched by display name (e.g. `zoey` → Zoey) so
 * locally added voices keep their metadata; unmatched ones stay selectable by
 * their raw ID. Available rows come first, with the catalog ones ahead of
 * extra checkpoint files.
 */
export function buildPhononVoiceOptions(availableIds: string[]): PhononVoiceOption[] {
	const available = new Set(availableIds);
	const catalogOptions = phononVoiceCatalog.map((voice) =>
		catalogOption(voice, available.has(voice.voice_id))
	);
	const extras: PhononVoiceOption[] = [];
	const seen = new Set<string>();

	for (const id of availableIds) {
		if (byId.has(id) || seen.has(id)) continue;
		seen.add(id);

		if (id === CHECKPOINT_DEFAULT_ID) {
			extras.push({
				label: 'Default (checkpoint)',
				value: id,
				description: 'Registered from default-voice.safetensors in the checkpoint',
				searchText: 'default checkpoint',
				available: true,
				disabled: false,
				voice: null
			});
			continue;
		}

		// Names are folded because locally generated files often use the display
		// name in lowercase instead of the catalog's voice_id.
		const voice = byFoldedName.get(foldName(id));
		extras.push({
			label: voice ? `${voice.name} (local)` : id,
			value: id,
			description: voice
				? voice.description
				: 'Voice file in the checkpoint (not listed in the catalog)',
			searchText: voice ? `${searchTerms(voice, id)} local` : id,
			available: true,
			disabled: false,
			voice: voice ?? null
		});
	}

	return [
		{
			label: 'Default',
			value: DEFAULT_VOICE_VALUE,
			description: "The checkpoint's default voice",
			searchText: 'default checkpoint',
			available: true,
			disabled: false,
			voice: null
		},
		...catalogOptions.filter((option) => option.available),
		...extras,
		...catalogOptions.filter((option) => !option.available)
	];
}
