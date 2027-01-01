import { describe, expect, it } from 'vitest';
import {
	hashWorkerPassword,
	PBKDF2_ITERATIONS,
	verifyWorkerPassword,
} from '../src/lib/password';

describe('Workers Web Crypto PBKDF2 password hashing', () => {
	it('produces unique salted pbkdf2_sha256 hashes and verifies matching passwords', async () => {
		const hashA = await hashWorkerPassword('correct-horse-battery-staple');
		const hashB = await hashWorkerPassword('correct-horse-battery-staple');

		expect(hashA).toMatch(new RegExp(`^pbkdf2_sha256\\$${PBKDF2_ITERATIONS}\\$[0-9a-f]{32}\\$[0-9a-f]{64}$`));
		expect(hashA).not.toBe(hashB);

		expect(
			await verifyWorkerPassword({
				hash: hashA,
				password: 'correct-horse-battery-staple',
			}),
		).toBe(true);

		expect(
			await verifyWorkerPassword({
				hash: hashA,
				password: 'wrong-password',
			}),
		).toBe(false);
	});

	it('normalizes Unicode (NFKC) consistently between hash and verify', async () => {
		// Composed 'é' (\u00e9) vs decomposed 'e' + '\u0301'
		const hash = await hashWorkerPassword('caf\u00e9-secret-123');
		expect(
			await verifyWorkerPassword({
				hash,
				password: 'cafe\u0301-secret-123',
			}),
		).toBe(true);
	});

	it('safely returns false on malformed or out-of-bounds stored hash strings', async () => {
		for (const invalid of [
			'',
			'not-a-hash',
			'pbkdf2_sha256$999999$00112233445566778899aabbccddeeff$' + 'a'.repeat(64),
			'pbkdf2_sha256$500$00112233445566778899aabbccddeeff$' + 'a'.repeat(64),
			'unknown_algo$100000$00112233445566778899aabbccddeeff$' + 'a'.repeat(64),
		]) {
			expect(
				await verifyWorkerPassword({
					hash: invalid,
					password: 'any-password',
				}),
			).toBe(false);
		}
	});
});
