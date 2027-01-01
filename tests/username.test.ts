import { describe, expect, it } from 'vitest';
import {
	buildProfilePath,
	isMatchingDisplayUsername,
	isValidUsername,
	MAX_USERNAME_LENGTH,
	MIN_USERNAME_LENGTH,
	normalizeUsername,
	validateUsernameInput,
} from '../src/lib/username';

describe('username validation, anti-impersonation, and profile path helpers', () => {
	it('accepts valid alphanumeric and underscore handles and preserves display casing', () => {
		const result = validateUsernameInput('  Think_Pad_01  ');
		expect(result).toEqual({
			valid: true,
			normalized: 'think_pad_01',
			display: 'Think_Pad_01',
		});
		expect(normalizeUsername('  Think_Pad_01 ')).toBe('think_pad_01');
		expect(isValidUsername('ada_lovelace')).toBe(true);
	});

	it('enforces minimum and maximum length bounds', () => {
		expect(validateUsernameInput('ab')).toEqual({
			valid: false,
			reason: 'too_short',
		});
		expect(validateUsernameInput('a'.repeat(MIN_USERNAME_LENGTH)).valid).toBe(true);
		expect(validateUsernameInput('a'.repeat(MAX_USERNAME_LENGTH)).valid).toBe(true);
		expect(validateUsernameInput('a'.repeat(MAX_USERNAME_LENGTH + 1))).toEqual({
			valid: false,
			reason: 'too_long',
		});
	});

	it('rejects special characters, path delimiters, spaces, and non-ASCII homoglyphs', () => {
		for (const bad of ['john-doe', 'john.doe', 'john doe', '@johndoe', 'john/doe', 'аdmin', '../etc']) {
			expect(validateUsernameInput(bad)).toEqual({
				valid: false,
				reason: 'invalid_characters',
			});
		}
	});

	it('blocks reserved system and impersonation handles case-insensitively', () => {
		for (const reserved of [
			'admin',
			'ADMIN',
			'Fesnuk',
			'onboarding',
			'settings',
			'api',
			'support',
			'terms',
			'contact',
			'courses',
			'checkout',
			'refund',
			'webhooks',
		]) {
			expect(validateUsernameInput(reserved)).toEqual({
				valid: false,
				reason: 'reserved',
			});
		}
	});

	it('allows displayUsername only when it is a casing variant of username', () => {
		expect(isMatchingDisplayUsername('thinkpad', 'ThinkPad')).toBe(true);
		expect(isMatchingDisplayUsername('ThinkPad', 'THINKPAD')).toBe(true);
		expect(isMatchingDisplayUsername('attacker123', 'OfficialUser')).toBe(false);
		expect(isMatchingDisplayUsername('admin', 'Admin')).toBe(false);
	});

	it('always builds leading-slash-anchored lowercase /@username paths safe for URL resolution', () => {
		const path = buildProfilePath('ThinkPad');
		expect(path).toBe('/@thinkpad');

		const resolved = new URL(path, 'https://fesn.uk');
		expect(resolved.origin).toBe('https://fesn.uk');
		expect(resolved.username).toBe('');
		expect(resolved.pathname).toBe('/@thinkpad');

		expect(() => buildProfilePath('evil.com/pwn')).toThrow(/Cannot build profile path/);
	});
});
