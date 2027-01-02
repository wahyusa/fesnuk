import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

function buildRuntimeEnv(d1: D1Database): Env {
	return {
		ASSETS: {} as Fetcher,
		DB: d1,
		BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
		BETTER_AUTH_URL: 'http://localhost:4321',
		GITHUB_CLIENT_ID: 'Iv23liTestGithubClientId',
		GITHUB_CLIENT_SECRET: 'test_github_client_secret',
		GOOGLE_CLIENT_ID: 'placeholder_google_client_id',
		GOOGLE_CLIENT_SECRET: 'placeholder_google_client_secret',
	} as Env;
}

describe('User identity: monotonic #1+ userNumber & @username claiming', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('allocates strictly increasing #1, #2, #3 userNumbers and never reuses deleted numbers', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const first = await ctx.internalAdapter.createUser({
			name: 'First User',
			email: 'first@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const second = await ctx.internalAdapter.createUser({
			name: 'Second User',
			email: 'second@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		expect(first.userNumber).toBe(1);
		expect(second.userNumber).toBe(2);

		// Delete user #2 and ensure the next user still receives #3 (monotonic, no reuse).
		const db = createDb(harness.d1);
		await db.delete(schema.user).where(eq(schema.user.id, second.id));

		const third = await ctx.internalAdapter.createUser({
			name: 'Third User',
			email: 'third@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		expect(third.userNumber).toBe(3);
	});

	it('claims @username with preserved displayUsername casing, checks availability, and prevents collisions', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const alice = await ctx.internalAdapter.createUser({
			name: 'Alice',
			email: 'alice@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const bob = await ctx.internalAdapter.createUser({
			name: 'Bob',
			email: 'bob@example.com',
			emailVerified: true,
		}, { method: 'email-password' });

		const aliceSession = await ctx.internalAdapter.createSession(alice.id, false);
		const bobSession = await ctx.internalAdapter.createSession(bob.id, false);

		// Create signed session cookies using Better Auth's internal cookie signer via `set-cookie` or bearer/signed cookie:
		const aliceCookie = await ctx.authCookies.sessionToken.name;
		const signCookie = async (token: string) => {
			const { serializeSignedCookie } = await import('better-call');
			const setCookie = await serializeSignedCookie(
				aliceCookie,
				token,
				ctx.secret,
				ctx.authCookies.sessionToken.attributes,
			);
			return setCookie.split(';')[0]!;
		};

		const aliceCookieHeader = await signCookie(aliceSession.token);
		const bobCookieHeader = await signCookie(bobSession.token);

		// Check availability before claiming
		const availBefore = await auth.handler(
			new Request('http://localhost:4321/api/auth/is-username-available', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({ username: 'Think_Pad' }),
			}),
		);
		expect(availBefore.status).toBe(200);
		expect(await availBefore.json()).toEqual({ available: true });

		// Reserved handles should be rejected as invalid
		const reservedAvail = await auth.handler(
			new Request('http://localhost:4321/api/auth/is-username-available', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({ username: 'admin' }),
			}),
		);
		expect(reservedAvail.status).toBe(422);

		// Client attempts to spoof `userNumber` (`input: false`) are rejected with 400
		const spoofRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/update-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: aliceCookieHeader,
				},
				body: JSON.stringify({
					userNumber: 999,
				}),
			}),
		);
		expect(spoofRes.status).toBe(400);

		// Alice claims `Think_Pad` -> normalized `think_pad`, display `Think_Pad`
		const claimRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/update-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: aliceCookieHeader,
				},
				body: JSON.stringify({
					username: 'Think_Pad',
				}),
			}),
		);
		expect(claimRes.status).toBe(200);

		const hydratedSession = await auth.api.getSession({
			headers: new Headers({ cookie: aliceCookieHeader }),
		});
		expect(hydratedSession?.user.username).toBe('think_pad');
		expect(hydratedSession?.user.displayUsername).toBe('Think_Pad');
		expect(hydratedSession?.user.userNumber).toBe(1);

		// Availability check now reports `available: false` (case-insensitively)
		const availAfter = await auth.handler(
			new Request('http://localhost:4321/api/auth/is-username-available', {
				method: 'POST',
				headers: { 'content-type': 'application/json', origin: 'http://localhost:4321' },
				body: JSON.stringify({ username: 'THINK_PAD' }),
			}),
		);
		expect(await availAfter.json()).toEqual({ available: false });

		// Bob cannot take Alice's username even with different casing
		const duplicateRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/update-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: bobCookieHeader,
				},
				body: JSON.stringify({ username: 'think_pad' }),
			}),
		);
		expect(duplicateRes.status).toBe(400);

		// Bob cannot impersonate another handle via mismatched `displayUsername`
		const impersonateRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/update-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: bobCookieHeader,
				},
				body: JSON.stringify({
					username: 'bob_real',
					displayUsername: 'Think_Pad',
				}),
			}),
		);
		expect(impersonateRes.status).toBe(400);
	});
});
