import { describe, expect, test } from 'bun:test';
import { sanitizeForTTS } from './ttsSanitize';

describe('sanitizeForTTS citations', () => {
	test('strips bare numeric references without speaking the digits', () => {
		expect(sanitizeForTTS('Emilia Mernes es argentina [1]. Tiene raíces en el interior [3].')).toBe(
			'Emilia Mernes es argentina. Tiene raíces en el interior.'
		);
	});

	test('strips lists, ranges and adjacent markers', () => {
		expect(sanitizeForTTS('Datos [1, 2] y más [1-3][12] al final.')).toBe('Datos y más al final.');
	});

	test('keeps numeric link labels and other bracketed words', () => {
		expect(sanitizeForTTS('Ver [1](https://ejemplo.com) y [nota] al final')).toBe(
			'Ver 1 y nota al final'
		);
	});
});
