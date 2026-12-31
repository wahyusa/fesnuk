import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

function buildRuntimeEnv(d1: D1Database, overrides: Partial<Record<keyof Env, string>> = {}): Env {
	return {
		ASSETS: {} as Fetcher,
		DB: d1,
		BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
		BETTER_AUTH_URL: 'http://localhost:4321',
		GITHUB_CLIENT_ID: 'Iv23liTestGithubClientId',
		GITHUB_CLIENT_SECRET: 'test_github_client_secret',
		GOOGLE_CLIENT_ID: 'placeholder_google_client_id',
		GOOGLE_CLIENT_SECRET: 'placeholder_google_client_secret',
		...overrides,
	} as Env;
}

describe('D1 SQL migrations + Drizzle + Better Auth integration', () => {
	let harness: MemoryD1Harness;

	beforeEach(async () => {
		harness = await createMigratedMemoryD1();
	});

	afterEach(() => {
		harness.close();
	});

	it('passes Better Auth runtime Drizzle schema validation and serves health & anonymous session endpoints', async () => {
		const backgroundPromises: Promise<unknown>[] = [];
		const cfContext = {
			waitUntil(promise: Promise<unknown>) {
				backgroundPromises.push(promise);
			},
			passThroughOnException() {},
		} as unknown as ExecutionContext;

		const auth = createAuth(buildRuntimeEnv(harness.d1), cfContext);

		const okRes = await auth.handler(new Request('http://localhost:4321/api/auth/ok'));
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({ ok: true });

		const sessionRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/get-session'),
		);
		expect(sessionRes.status).toBe(200);
		expect(await sessionRes.json()).toBeNull();

		await Promise.all(backgroundPromises);
	});

	it('starts GitHub OAuth flow with state persistence in D1 while rejecting unconfigured Google placeholder', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));

		const githubSignInRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					provider: 'github',
					callbackURL: '/',
				}),
			}),
		);

		expect(githubSignInRes.status).toBe(200);
		const githubPayload = (await githubSignInRes.json()) as { url: string; redirect: boolean };
		const authorizeUrl = new URL(githubPayload.url);

		expect(authorizeUrl.origin).toBe('https://github.com');
		expect(authorizeUrl.pathname).toBe('/login/oauth/authorize');
		expect(authorizeUrl.searchParams.get('client_id')).toBe('Iv23liTestGithubClientId');
		expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(
			'http://localhost:4321/api/auth/callback/github',
		);
		expect(authorizeUrl.searchParams.get('state')).toBeTruthy();

		// OAuth state should be persisted in the migrated `verification` table in D1.
		const db = createDb(harness.d1);
		const verifications = await db.select().from(schema.verification);
		expect(verifications.length).toBe(1);

		// Google is left as `placeholder_*`, so social sign-in must refuse rather than redirect with a fake client_id.
		const googleSignInRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/sign-in/social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
				},
				body: JSON.stringify({
					provider: 'google',
					callbackURL: '/',
				}),
			}),
		);
		expect(googleSignInRes.status).toBeGreaterThanOrEqual(400);
	});

	it('enforces relational integrity and ON DELETE CASCADE across user, account, and session tables', async () => {
		const db = createDb(harness.d1);
		const now = new Date();
		const expires = new Date(now.getTime() + 60_000);

		await db.insert(schema.user).values({
			id: 'usr_1',
			name: 'Ada Lovelace',
			email: 'ada@example.com',
			emailVerified: true,
			createdAt: now,
			updatedAt: now,
		});

		await db.insert(schema.account).values({
			id: 'acc_1',
			accountId: '12345',
			providerId: 'github',
			userId: 'usr_1',
			createdAt: now,
			updatedAt: now,
		});

		await db.insert(schema.session).values({
			id: 'ses_1',
			token: 'tok_unique_1',
			userId: 'usr_1',
			expiresAt: expires,
			createdAt: now,
			updatedAt: now,
		});

		const hydratedUser = await db.query.user.findFirst({
			where: eq(schema.user.id, 'usr_1'),
			with: {
				accounts: true,
				sessions: true,
			},
		});

		expect(hydratedUser?.accounts).toHaveLength(1);
		expect(hydratedUser?.sessions).toHaveLength(1);

		await db.delete(schema.user).where(eq(schema.user.id, 'usr_1'));

		expect(await db.select().from(schema.account)).toHaveLength(0);
		expect(await db.select().from(schema.session)).toHaveLength(0);
	});
});
