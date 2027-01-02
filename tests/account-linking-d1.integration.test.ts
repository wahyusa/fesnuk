import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, schema } from '../src/db/index';
import { createAuth } from '../src/lib/auth';
import { createMigratedMemoryD1, type MemoryD1Harness } from './helpers/memory-d1';

function buildRuntimeEnv(
	d1: D1Database,
	overrides: Partial<Record<keyof Env, string>> = {},
): Env {
	return {
		ASSETS: {} as Fetcher,
		DB: d1,
		BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
		BETTER_AUTH_URL: 'http://localhost:4321',
		GITHUB_CLIENT_ID: 'Iv23liTestGithubClientId',
		GITHUB_CLIENT_SECRET: 'test_github_client_secret',
		GOOGLE_CLIENT_ID: '123456789-test.apps.googleusercontent.com',
		GOOGLE_CLIENT_SECRET: 'GOCSPX-test_google_secret',
		...overrides,
	} as Env;
}

describe('Multi-social account linking, listing, unlinking & token encryption', () => {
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

	it('lists linked accounts without leaking tokens and blocks unlinking the last remaining account', async () => {
		const auth = createAuth(buildRuntimeEnv(harness.d1));
		const ctx = await auth.$context;

		const user = await ctx.internalAdapter.createUser({
			name: 'Wahyu',
			email: 'wahyu@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const ghAccount = await ctx.internalAdapter.createAccount({
			userId: user.id,
			providerId: 'github',
			accountId: 'gh_999',
			accessToken: 'secret_access_token_should_not_leak',
			scope: 'read:user,user:email',
		});

		const cookieHeader = await createSignedSessionCookie(auth, user.id);

		const listRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/list-accounts', {
				headers: { cookie: cookieHeader },
			}),
		);
		expect(listRes.status).toBe(200);
		const accounts = (await listRes.json()) as Array<Record<string, unknown>>;
		expect(accounts).toHaveLength(1);
		expect(accounts[0]?.id).toBe(ghAccount.id);
		expect(accounts[0]?.providerId).toBe('github');
		expect(accounts[0]?.scopes).toEqual(['read:user', 'user:email']);
		// Raw OAuth tokens must never be returned by `/list-accounts`
		expect(accounts[0]).not.toHaveProperty('accessToken');
		expect(accounts[0]).not.toHaveProperty('refreshToken');

		// Attempting to unlink the sole account must fail to prevent locking the user out
		const unlinkSoleRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/unlink-account', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({ accountId: ghAccount.id }),
			}),
		);
		expect(unlinkSoleRes.status).toBe(400);
	});

	it('initiates OAuth link flow for an authenticated user and rejects unconfigured placeholder providers', async () => {
		const auth = createAuth(
			buildRuntimeEnv(harness.d1, {
				GOOGLE_CLIENT_ID: 'placeholder_google_client_id',
				GOOGLE_CLIENT_SECRET: 'placeholder_google_client_secret',
			}),
		);
		const ctx = await auth.$context;

		const user = await ctx.internalAdapter.createUser({
			name: 'Wahyu',
			email: 'wahyu@example.com',
			emailVerified: true,
		}, { method: 'email-password' });
		const cookieHeader = await createSignedSessionCookie(auth, user.id);

		// Configured provider (GitHub) starts link flow and records link verification state in D1
		const linkGithubRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/link-social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({
					provider: 'github',
					callbackURL: '/settings',
				}),
			}),
		);
		expect(linkGithubRes.status).toBe(200);
		const linkPayload = (await linkGithubRes.json()) as { url: string; redirect: boolean };
		const authUrl = new URL(linkPayload.url);
		expect(authUrl.origin).toBe('https://github.com');
		expect(authUrl.searchParams.get('redirect_uri')).toBe(
			'http://localhost:4321/api/auth/callback/github',
		);

		// Unconfigured placeholder provider (Google) refuses cleanly with 404
		const linkGoogleRes = await auth.handler(
			new Request('http://localhost:4321/api/auth/link-social', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: cookieHeader,
				},
				body: JSON.stringify({
					provider: 'google',
					callbackURL: '/settings',
				}),
			}),
		);
		expect(linkGoogleRes.status).toBe(404);
	});

	it('allows unlinking a secondary account when 2+ accounts exist and blocks cross-user account unlinking', async () => {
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

		const aliceGh = await ctx.internalAdapter.createAccount({
			userId: alice.id,
			providerId: 'github',
			accountId: 'gh_alice',
		});
		const aliceGoogle = await ctx.internalAdapter.createAccount({
			userId: alice.id,
			providerId: 'google',
			accountId: 'gg_alice',
		});
		const bobGh = await ctx.internalAdapter.createAccount({
			userId: bob.id,
			providerId: 'github',
			accountId: 'gh_bob',
		});
		await ctx.internalAdapter.createAccount({
			userId: bob.id,
			providerId: 'google',
			accountId: 'gg_bob',
		});

		const aliceCookie = await createSignedSessionCookie(auth, alice.id);

		// Alice cannot unlink Bob's account ID
		const crossUserUnlink = await auth.handler(
			new Request('http://localhost:4321/api/auth/unlink-account', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: aliceCookie,
				},
				body: JSON.stringify({ accountId: bobGh.id }),
			}),
		);
		expect(crossUserUnlink.status).toBe(400);

		// Alice can unlink Google since GitHub remains linked
		const validUnlink = await auth.handler(
			new Request('http://localhost:4321/api/auth/unlink-account', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: 'http://localhost:4321',
					cookie: aliceCookie,
				},
				body: JSON.stringify({ accountId: aliceGoogle.id }),
			}),
		);
		expect(validUnlink.status).toBe(200);
		expect(await validUnlink.json()).toEqual({ status: true });

		const db = createDb(harness.d1);
		const remainingAliceAccounts = await db
			.select()
			.from(schema.account)
			.where(eq(schema.account.userId, alice.id));
		expect(remainingAliceAccounts).toHaveLength(1);
		expect(remainingAliceAccounts[0]?.id).toBe(aliceGh.id);
	});
});
