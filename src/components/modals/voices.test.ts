import { describe, expect, test } from 'bun:test';
import { buildPhononVoiceOptions, findPhononVoice, phononVoiceCatalog } from './voices';

describe('phonon voice catalog', () => {
	test('catalog records expose the fields used by the picker', () => {
		expect(phononVoiceCatalog.length).toBeGreaterThan(0);
		const zoey = findPhononVoice('NbpkqMVS3CJeq2j8');
		expect(zoey?.name).toBe('Zoey');
		expect(zoey?.locale).toBe('en-us');
		expect(zoey?.description.length).toBeGreaterThan(0);
	});

	test('shows every voice, default first, available ones before unavailable ones', () => {
		const firstAvailable = phononVoiceCatalog[0]!.voice_id;
		const options = buildPhononVoiceOptions([firstAvailable]);

		expect(options).toHaveLength(phononVoiceCatalog.length + 1);
		expect(options[0]!.value).toBe('');
		expect(options[0]!.disabled).toBe(false);
		expect(options[1]!.value).toBe(firstAvailable);
		expect(options[1]!.available).toBe(true);
		expect(options[1]!.disabled).toBe(false);
		expect(options.slice(2).every((option) => option.disabled && !option.available)).toBe(true);
		expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
	});

	test('search text covers metadata beyond the name', () => {
		const option = buildPhononVoiceOptions([]).find((entry) => entry.label === 'Azucena');
		expect(option).toBeDefined();
		expect(option!.disabled).toBe(true);
		expect(option!.searchText).toContain('KJpIQlbYrZPA4aLq');
		expect(option!.searchText).toContain('es-mx');
		expect(option!.searchText).toContain('Older Adult');
	});

	test('adds checkpoint voices absent from the catalog', () => {
		const options = buildPhononVoiceOptions(['zoey', 'default', 'custom-voice']);

		const local = options.find((option) => option.value === 'zoey');
		expect(local?.label).toBe('Zoey (local)');
		expect(local?.description).toBe(findPhononVoice('NbpkqMVS3CJeq2j8')?.description);
		expect(local?.voice?.name).toBe('Zoey');
		expect(local?.available).toBe(true);
		expect(local?.disabled).toBe(false);
		expect(local?.searchText).toContain('local');

		const checkpointDefault = options.find((option) => option.value === 'default');
		expect(checkpointDefault?.label).toBe('Default (checkpoint)');
		expect(checkpointDefault?.available).toBe(true);

		const unknown = options.find((option) => option.value === 'custom-voice');
		expect(unknown?.label).toBe('custom-voice');
		expect(unknown?.voice).toBeNull();
		expect(unknown?.disabled).toBe(false);
		expect(unknown?.searchText).toContain('custom-voice');
	});

	test('keeps both the catalog voice and a local copy when both are registered', () => {
		const options = buildPhononVoiceOptions(['NbpkqMVS3CJeq2j8', 'zoey', 'zoey']);
		const zoeyValues = options
			.filter((option) => option.voice?.name === 'Zoey')
			.map((o) => o.value);
		expect(zoeyValues).toEqual(['NbpkqMVS3CJeq2j8', 'zoey']);
	});

	test('orders catalog-available, extra checkpoint voices, then unavailable ones', () => {
		const firstAvailable = phononVoiceCatalog[0]!.voice_id;
		const options = buildPhononVoiceOptions([firstAvailable, 'zoey']);

		expect(options[0]!.value).toBe('');
		expect(options[1]!.value).toBe(firstAvailable);
		expect(options[2]!.value).toBe('zoey');
		expect(options.slice(3).every((option) => option.disabled && !option.available)).toBe(true);
	});
});
