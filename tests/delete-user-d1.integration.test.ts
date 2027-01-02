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
		GOOGLE_CLIENT_ID: '123456789-test.apps.googleusercontent.com',
		GOOGLE_CLIENT_SECRET: 'GOCSPX-test_google_secret',
		RESEND_API_KEY: 're_test_api_key_123',
		EMAIL_FROM: 'PT Fesnuk Rajin Skrol <noreply@fesn.uk>',
		EMAIL_REPLY_TO: 'support@fesn.uk',
	} as Env;
}

describe('Account deletion (`POST /api/auth/delete-user`)', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	async function createSignedSessionCookie(auth: ReturnType<typeof createAuth>, userId: string) {
		const ctx = await auth.$context;
		const session = await ctx.internalAdapter.createSession(userId, false);
		const { serializeSignedCookie } = await import('better-call');
		const serialized = await serializeSignedCookie(
			ctx.authCookies.sessionToken.name,
			session.token,
			ctx.secret,
			ctx.authCookies.sessionToken.attributes,
		);
		return serialized.split(';')[0]!;
	}

	it('rejects unauthenticated or wrong-password deletion attempts and keeps user data intact', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const user = await ctx.internalAdapter.createUser({
			name: 'Protected User',
			email: 'protected@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const passwordHash = await ctx.password.hash('CorrectPassword123!');
		await ctx.internalAdapter.linkAccount({
			userId: user.id,
			providerId: 'credential',
			accountId: user.id,
			password: passwordHash,
		});
		const cookieHeader = await createSignedSessionCookie(auth, user.id);

		// Unauthenticated attempt -> 401
		const anonRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/delete-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({}),
			}),
		);
		expect(anonRes.status).toBe(401);

		// Wrong password attempt -> 400
		const wrongPwRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/delete-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ password: 'WrongPassword999!' }),
			}),
		);
		expect(wrongPwRes.status).toBe(400);

		const db = createDb(harness.d1);
		expect(await db.select().from(schema.user)).toHaveLength(1);
	});

	it('deletes the user, cascades linked accounts & sessions, clears cookies, and never reuses userNumber', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const firstUser = await ctx.internalAdapter.createUser({
			name: 'Departing User',
			email: 'departing@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		expect(firstUser.userNumber).toBe(1);

		await ctx.internalAdapter.createAccount({
			userId: firstUser.id,
			providerId: 'github',
			accountId: 'gh_departing',
		});
		await ctx.internalAdapter.createAccount({
			userId: firstUser.id,
			providerId: 'google',
			accountId: 'gg_departing',
		});

		const cookieHeader = await createSignedSessionCookie(auth, firstUser.id);

		const deleteRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/delete-user', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({}),
			}),
		);
		expect(deleteRes.status).toBe(200);
		expect(await deleteRes.json()).toEqual({
			success: true,
			message: 'User deleted',
		});
		expect(deleteRes.headers.get('set-cookie')).toContain('Max-Age=0');

		// User, accounts, and sessions must all be gone from D1
		const db = createDb(harness.d1);
		expect(await db.select().from(schema.user)).toHaveLength(0);
		expect(await db.select().from(schema.account)).toHaveLength(0);
		expect(await db.select().from(schema.session)).toHaveLength(0);

		// Next registered GitHub user must still receive #2 (never reuses #1)
		const nextUser = await ctx.internalAdapter.createUser({
			name: 'Next User',
			email: 'next@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		expect(nextUser.userNumber).toBe(2);
	});
});
